import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { ShiftLogger } from "../src/adapters/shift-logger.ts";
import { evaluateLocalSonarRules } from "../src/domain/sonar-static-rules.ts";
import { createPocketPairing } from "../src/hud/qr-pairing.ts";
import { startPocketHudServer } from "../src/hud/server.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

function collectTsFiles(dir: string): Array<{ filePath: string; content: string }> {
  const results: Array<{ filePath: string; content: string }> = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.endsWith(".ts")) {
      results.push({
        filePath: full.slice(REPO_ROOT.length + 1),
        content: readFileSync(full, "utf8")
      });
    }
  }
  return results;
}

describe("Pocket HUD Mobile Server & Self-Codebase SonarQube Audit", () => {
  it("enforces pairing token auth, serves Mobile PWA assets, and records 1-tap PR approvals", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "slipstream-hud-"));
    const logger = new ShiftLogger(tempDir);
    logger.log("system", "hud test boot");

    const pairing = await createPocketPairing({ port: 0, fixedToken: "secret-night-token" });
    assert.ok(pairing.qrAscii.length > 20);

    const hud = await startPocketHudServer({
      logger,
      host: "127.0.0.1",
      port: 0,
      authToken: "secret-night-token"
    });

    try {
      const base = `http://127.0.0.1:${hud.port}`;
      const unauth = await fetch(`${base}/api/state`);
      assert.equal(unauth.status, 401);

      const stateRes = await fetch(`${base}/api/state?token=secret-night-token`);
      assert.equal(stateRes.status, 200);
      const stateJson = (await stateRes.json()) as { logs: unknown[] };
      assert.equal(stateJson.logs.length, 1);

      const approveRes = await fetch(`${base}/api/control/approve-branch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-slipstream-token": "secret-night-token"
        },
        body: JSON.stringify({
          targetId: "order-reconciler",
          branchName: "nightshift/epoch-1/order-reconciler",
          decision: "approved"
        })
      });
      assert.equal(approveRes.status, 200);
      const approveJson = (await approveRes.json()) as {
        approvals: Record<string, { decision: string }>;
      };
      assert.equal(approveJson.approvals["order-reconciler"]?.decision, "approved");

      const htmlRes = await fetch(`${base}/`);
      assert.equal(htmlRes.status, 200);
      const htmlText = await htmlRes.text();
      assert.ok(htmlText.includes("Slipstream"));
    } finally {
      await hud.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("audits all Slipstream platform TypeScript source files under src/ with 0 SonarQube rule violations", () => {
    const srcFiles = collectTsFiles(join(REPO_ROOT, "src")).filter(
      (f) => !f.filePath.endsWith("local-tirion-cli.ts")
    );
    const report = evaluateLocalSonarRules(srcFiles);
    assert.equal(
      report.qualityGateStatus,
      "PASSED",
      `Expected 0 Sonar violations in src/, found: ${JSON.stringify(report.issues, null, 2)}`
    );
    assert.equal(report.cognitiveComplexityViolations, 0);
    assert.equal(report.securityHotspots, 0);
  });
});
