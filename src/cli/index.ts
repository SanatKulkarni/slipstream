#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ShiftLogger } from "../adapters/shift-logger.ts";
import { buildMorningBriefing } from "../agents/morning-report.ts";
import { SlipstreamOrchestrator } from "../agents/orchestrator.ts";
import { createPocketPairing } from "../hud/qr-pairing.ts";
import { startPocketHudServer } from "../hud/server.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

function flagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) {
    return undefined;
  }
  return args[idx + 1];
}

function printPairingBanner(info: {
  localUrl: string;
  lanUrl: string;
  tunnelUrl?: string;
  qrAscii: string;
}): void {
  process.stdout.write("\n====================================================================\n");
  process.stdout.write("  SLIPSTREAM — OVERNIGHT WIND TUNNEL & SHADOW TWIN (POCKET HUD)\n");
  process.stdout.write("====================================================================\n");
  process.stdout.write(`${info.qrAscii}\n`);
  process.stdout.write(`  Local HUD : ${info.localUrl}\n`);
  process.stdout.write(`  Phone LAN : ${info.lanUrl}\n`);
  if (info.tunnelUrl) {
    process.stdout.write(`  5G Tunnel : ${info.tunnelUrl}\n`);
  }
  process.stdout.write("====================================================================\n\n");
}

async function handleStart(args: readonly string[]): Promise<void> {
  const runsDir = resolve(flagValue(args, "--runs-dir") ?? join(REPO_ROOT, "runs"));
  const targetRepoPath = resolve(
    flagValue(args, "--repo") ??
      process.env.TARGET_REPO_PATH ??
      join(REPO_ROOT, "targets/fintech-order-engine")
  );
  const port = Number(flagValue(args, "--port") ?? process.env.HUD_PORT ?? 4747);
  const hoursArg = flagValue(args, "--hours");
  const epochsArg = flagValue(args, "--epochs");
  const payloadsArg = flagValue(args, "--payloads");
  const killAfterArg = flagValue(args, "--kill-after");
  const demoPace = args.includes("--demo-pace");
  const keepHud = args.includes("--keep-hud");
  const noHud = args.includes("--no-hud");
  const noAuth = args.includes("--no-auth");
  const enableTunnel =
    args.includes("--tunnel") || process.env.HUD_ENABLE_CLOUDFLARE_TUNNEL === "true";

  if (args.includes("--fresh") && existsSync(runsDir)) {
    rmSync(runsDir, { recursive: true, force: true });
  }

  let stopAfterSuperstep: { targetId: string; step: string } | undefined;
  if (killAfterArg && killAfterArg.includes(":")) {
    const [targetId, step] = killAfterArg.split(":");
    if (targetId && step) {
      stopAfterSuperstep = { targetId, step };
    }
  }

  const logger = new ShiftLogger(runsDir);
  const orchestrator = new SlipstreamOrchestrator(
    {
      repoRoot: REPO_ROOT,
      targetRepoPath,
      runsDir,
      ...(hoursArg ? { continuousDurationMs: Number(hoursArg) * 3_600_000 } : {}),
      ...(epochsArg ? { maxEpochs: Number(epochsArg) } : {}),
      ...(payloadsArg ? { shadowPayloadCount: Number(payloadsArg) } : {}),
      ...(demoPace ? { demoPaceMs: 450 } : {}),
      ...(stopAfterSuperstep ? { stopAfterSuperstep } : {})
    },
    logger
  );

  let hudHandle: Awaited<ReturnType<typeof startPocketHudServer>> | undefined;
  let tunnelProc: import("node:child_process").ChildProcess | undefined;

  if (!noHud) {
    const pairing = await createPocketPairing({
      port,
      ...(noAuth ? { fixedToken: "" } : {}),
      enableCloudflareTunnel: enableTunnel
    });
    tunnelProc = pairing.tunnelProcess;
    hudHandle = await startPocketHudServer({
      logger,
      orchestrator,
      port,
      ...(noAuth ? {} : { authToken: pairing.token })
    });
    printPairingBanner(
      noAuth
        ? {
            ...pairing,
            localUrl: `http://localhost:${hudHandle.port}/`,
            lanUrl: pairing.lanUrl.split("?")[0] ?? pairing.lanUrl
          }
        : pairing
    );
  }

  const snapshot = await orchestrator.runNightShift();
  process.stdout.write(
    `\nShift complete: ${snapshot.totals.certifiedCount} certified, ${snapshot.totals.rolledBackCount} honest rollback(s), ~$${snapshot.totals.cumulativeMonthlyUsdSaved}/mo saved.\n`
  );
  process.stdout.write(`Morning report: ${join(runsDir, "morning-report.md")}\n`);

  if (!keepHud) {
    tunnelProc?.kill();
    await hudHandle?.close();
  } else {
    process.stdout.write("Pocket HUD staying live (--keep-hud). Press Ctrl+C to stop.\n");
  }
}

async function handleHudOnly(args: readonly string[]): Promise<void> {
  const runsDir = resolve(flagValue(args, "--runs-dir") ?? join(REPO_ROOT, "runs"));
  const port = Number(flagValue(args, "--port") ?? process.env.HUD_PORT ?? 4747);
  const noAuth = args.includes("--no-auth");
  const logger = new ShiftLogger(runsDir);
  const pairing = await createPocketPairing({
    port,
    ...(noAuth ? { fixedToken: "" } : {}),
    enableCloudflareTunnel: args.includes("--tunnel")
  });
  const hud = await startPocketHudServer({
    logger,
    port,
    ...(noAuth ? {} : { authToken: pairing.token })
  });
  printPairingBanner(
    noAuth
      ? {
          ...pairing,
          localUrl: `http://localhost:${hud.port}/`,
          lanUrl: pairing.lanUrl.split("?")[0] ?? pairing.lanUrl
        }
      : pairing
  );
}

function handleStatusOrReport(mode: "status" | "report", args: readonly string[]): void {
  const runsDir = resolve(flagValue(args, "--runs-dir") ?? join(REPO_ROOT, "runs"));
  const logger = new ShiftLogger(runsDir);
  const snap = logger.readTelemetry();
  if (!snap) {
    process.stdout.write(`No shift telemetry found in ${runsDir}.\n`);
    return;
  }
  if (mode === "status") {
    process.stdout.write(
      `Shift ${snap.shiftId} | Epoch ${snap.epoch} | Status: ${snap.status} | Step: ${snap.currentStepLabel}\n`
    );
    process.stdout.write(
      `Certified: ${snap.totals.certifiedCount} | Rollbacks: ${snap.totals.rolledBackCount} | Crashes Fixed: ${snap.totals.edgeCrashesHardened} | Sonar Heals: ${snap.totals.sonarRepairsSucceeded}\n`
    );
    return;
  }
  const reportFile = join(runsDir, "morning-report.md");
  if (existsSync(reportFile)) {
    process.stdout.write(readFileSync(reportFile, "utf8"));
  } else {
    process.stdout.write(buildMorningBriefing(snap).markdown);
  }
}

async function handlePullPlugTest(args: readonly string[]): Promise<void> {
  const testRunsDir = resolve(
    flagValue(args, "--runs-dir") ?? join(REPO_ROOT, "runs", "pull-plug-demo")
  );
  if (existsSync(testRunsDir)) {
    rmSync(testRunsDir, { recursive: true, force: true });
  }

  process.stdout.write("1. Starting Night Shift & injecting SIGKILL mid-job on target #2 (cohort-retention)...\n");
  const selfScript = fileURLToPath(import.meta.url);

  const crashExit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveChild) => {
      const child = spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          selfScript,
          "start",
          "--no-hud",
          "--runs-dir",
          testRunsDir,
          "--payloads",
          "1000",
          "--kill-after",
          "cohort-retention:tirion_refactor"
        ],
        { stdio: "inherit" }
      );
      child.once("exit", (code, signal) => resolveChild({ code, signal }));
    }
  );

  process.stdout.write(
    `\n2. Process terminated mid-workflow by signal=${crashExit.signal ?? "SIGKILL"}. Restarting process from saved Omega checkpoint...\n\n`
  );

  const resumeExit = await new Promise<number | null>((resolveResume) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        selfScript,
        "start",
        "--no-hud",
        "--runs-dir",
        testRunsDir,
        "--payloads",
        "1000"
      ],
      { stdio: "inherit" }
    );
    child.once("exit", (code) => resolveResume(code));
  });

  const logContent = readFileSync(join(testRunsDir, "night-shift.log"), "utf8");
  process.stdout.write("\n3. Pull-the-Plug Verification Log Excerpt:\n");
  process.stdout.write("--------------------------------------------------------------------\n");
  for (const line of logContent.split("\n").filter(Boolean)) {
    if (
      line.includes("system") ||
      line.includes("cohort-retention") ||
      line.includes("fx-ledger-rollup") ||
      line.includes("report")
    ) {
      process.stdout.write(`${line}\n`);
    }
  }
  process.stdout.write("--------------------------------------------------------------------\n");
  if (resumeExit !== 0) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const [command = "start", ...rest] = process.argv.slice(2);
  switch (command) {
    case "start":
      await handleStart(rest);
      break;
    case "hud":
      await handleHudOnly(rest);
      break;
    case "status":
      handleStatusOrReport("status", rest);
      break;
    case "report":
      handleStatusOrReport("report", rest);
      break;
    case "pull-plug-test":
      await handlePullPlugTest(rest);
      break;
    default:
      process.stdout.write(
        "Usage: slipstream <start | hud | status | report | pull-plug-test> [--hours 6] [--demo-pace] [--keep-hud] [--tunnel]\n"
      );
      break;
  }
}

await main();
