import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { SlipstreamMemoryVault } from "../src/agents/memory-quarantine.ts";
import { readTargetCheckpoint } from "../src/agents/workflow.ts";
import type { ShiftTelemetrySnapshot } from "../src/domain/types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const CLI_PATH = join(REPO_ROOT, "src/cli/index.ts");

function runCliSubprocess(args: readonly string[]): Promise<{
  code: number | null;
  signal: NodeJS.Signals | null;
}> {
  return new Promise((resolveProc) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", CLI_PATH, ...args], {
      cwd: REPO_ROOT,
      stdio: "ignore"
    });
    child.once("exit", (code, signal) => resolveProc({ code, signal }));
  });
}

describe("End-to-End Pull-the-Plug SIGKILL Recovery & Closed-Loop Certification", () => {
  it("survives SIGKILL mid-target, repeats 0 completed supersteps, self-heals S3776 via Tirion --resume, and rolls back payload #714 drift", async () => {
    const tempRunsDir = mkdtempSync(join(tmpdir(), "slipstream-sigkill-"));
    try {
      // 1. Run until target #2 (cohort-retention) finishes superstep `tirion_refactor`, then inject real SIGKILL
      const killed = await runCliSubprocess([
        "start",
        "--no-hud",
        "--runs-dir",
        tempRunsDir,
        "--payloads",
        "750",
        "--kill-after",
        "cohort-retention:tirion_refactor"
      ]);
      assert.equal(killed.signal, "SIGKILL");

      // Inspect atomic write-ahead Omega checkpoint saved on disk before SIGKILL
      const savedCp = readTargetCheckpoint(join(tempRunsDir, "checkpoints"), 1, "cohort-retention");
      assert.ok(savedCp, "Expected cohort-retention Omega checkpoint on disk");
      assert.ok(savedCp.checkpoint.completedNodeIds.includes("profile_baseline"));
      assert.ok(savedCp.checkpoint.completedNodeIds.includes("tirion_refactor"));
      assert.deepEqual(savedCp.checkpoint.nextNodeIds, ["shadow_verify"]);

      // 2. Restart fresh process on the same runsDir — must resume from shadow_verify
      const resumed = await runCliSubprocess([
        "start",
        "--no-hud",
        "--runs-dir",
        tempRunsDir,
        "--payloads",
        "750"
      ]);
      assert.equal(resumed.code, 0);

      // 3. Verify zero repeated completed work in runs/night-shift.log
      const humanLog = readFileSync(join(tempRunsDir, "night-shift.log"), "utf8");
      const logLines = humanLog.split("\n").filter(Boolean);

      assert.ok(
        logLines.some((l) => l.includes("picked up again from cohort-retention · step 4 of 6")),
        "Expected exact step 4 of 6 recovery message in runs/night-shift.log"
      );

      const orderProfileRuns = logLines.filter(
        (l) => l.includes("profiler") && l.includes("order-reconciler: fitted")
      );
      const cohortProfileRuns = logLines.filter(
        (l) => l.includes("profiler") && l.includes("cohort-retention: fitted")
      );
      assert.equal(orderProfileRuns.length, 1, "Target 1 baseline profiling must not repeat after restart");
      assert.equal(cohortProfileRuns.length, 1, "Target 2 baseline profiling must not repeat after restart");

      // 4. Verify telemetry outcomes: 5 certified, 1 honest rollback (#714), 1 Sonar S3776 self-heal
      const telemetry = JSON.parse(
        readFileSync(join(tempRunsDir, "telemetry.json"), "utf8")
      ) as ShiftTelemetrySnapshot;

      assert.equal(telemetry.recoveredFromCrash, true);
      assert.equal(telemetry.totals.certifiedCount, 5);
      assert.equal(telemetry.totals.rolledBackCount, 1);
      assert.equal(telemetry.totals.sonarRepairsSucceeded, 1);
      assert.ok(telemetry.totals.edgeCrashesHardened >= 2);

      const cohortRec = telemetry.targets.find((t) => t.target.id === "cohort-retention");
      assert.equal(cohortRec?.phase, "S6_CERTIFIED_PR");
      assert.equal(cohortRec?.sonarHistory.length, 2);
      assert.equal(cohortRec?.sonarHistory[0]?.qualityGateStatus, "FAILED");
      assert.equal(cohortRec?.sonarHistory[1]?.qualityGateStatus, "PASSED");
      assert.ok(cohortRec?.tirionReceipts[1]?.resumedFromSessionId);

      const fxRec = telemetry.targets.find((t) => t.target.id === "fx-ledger-rollup");
      assert.equal(fxRec?.phase, "S6_ROLLED_BACK");
      assert.match(fxRec?.rollbackReason ?? "", /payload #714/);
      assert.ok(existsSync(join(tempRunsDir, "repros", "fx-ledger-rollup-payload-714.json")));

      // 5. Verify @future-agi/omega-memory quarantine exclusion on default recall vs explicit quarantine listing
      const vault = new SlipstreamMemoryVault(join(tempRunsDir, "omega-memory.json"));
      const endorsed = await vault.recallEndorsedInsights("optimization", 20);
      const quarantined = await vault.listQuarantinedRollbacks(20);
      assert.equal(endorsed.length, 5);
      assert.equal(quarantined.length, 1);
      assert.ok(existsSync(join(tempRunsDir, "morning-report.md")));
    } finally {
      rmSync(tempRunsDir, { recursive: true, force: true });
    }
  });
});
