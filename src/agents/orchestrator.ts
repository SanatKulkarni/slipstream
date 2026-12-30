import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  runDifferentialShadowReplay,
  runEmpiricalWindTunnel,
  saveFailingReproArtifact
} from "../adapters/benchmark-sandbox.ts";
import { GitSandboxManager } from "../adapters/git-worktree.ts";
import { ShiftLogger } from "../adapters/shift-logger.ts";
import { SonarQubeCertifierClient } from "../adapters/sonarqube-client.ts";
import { SupervisedTirionWorker } from "../adapters/tirion-worker.ts";
import { estimateCloudCostImpact } from "../domain/cost-estimator.ts";
import type {
  ShiftTelemetrySnapshot,
  TargetModuleDescriptor,
  TargetShiftRecord
} from "../domain/types.ts";
import { SlipstreamMemoryVault } from "./memory-quarantine.ts";
import { buildMorningBriefing, dispatchMorningWebhookIfConfigured } from "./morning-report.ts";
import { openSlipstreamSociety, type SlipstreamAgentRole } from "./society.ts";
import { readTargetCheckpoint, runOrResumeTargetWorkflow } from "./workflow.ts";

export interface OrchestratorConfig {
  readonly repoRoot: string;
  readonly targetRepoPath: string;
  readonly runsDir: string;
  readonly maxEpochs?: number;
  readonly continuousDurationMs?: number;
  readonly shadowPayloadCount?: number;
  readonly benchmarkSizes?: readonly number[];
  readonly maxSonarRepairs?: number;
  readonly demoPaceMs?: number;
  readonly stopAfterSuperstep?: { readonly targetId: string; readonly step: string };
}

interface PersistedTargetsState {
  readonly shiftId: string;
  readonly startedAt: string;
  readonly lastPid: number;
  readonly cleanExit: boolean;
  readonly epoch: number;
  readonly records: Record<string, TargetShiftRecord>;
}

function loadTargetManifest(targetRepoDir: string): {
  targets: TargetModuleDescriptor[];
  seedsByTarget: Record<string, Record<string, unknown>[]>;
} {
  const manifestPath = join(targetRepoDir, "slipstream.manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`Target manifest not found at ${manifestPath}`);
  }
  const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    targets: TargetModuleDescriptor[];
  };
  const seedsPath = join(targetRepoDir, "fixtures", "shadow-seeds.json");
  const seedsByTarget = existsSync(seedsPath)
    ? (JSON.parse(readFileSync(seedsPath, "utf8")) as Record<string, Record<string, unknown>[]>)
    : {};
  return { targets: parsed.targets, seedsByTarget };
}

/**
 * Coordinates the 5-agent Omega Night Shift crew across targets and multi-hour soak epochs:
 * - Persists state atomically after every superstep and shadow batch cursor.
 * - Detects unexpected process termination (`cleanExit === false`) and logs exact recovery step.
 * - Exposes live pause/resume and telemetry hooks for the Phone Pocket HUD.
 */
export class SlipstreamOrchestrator {
  readonly config: OrchestratorConfig;
  readonly logger: ShiftLogger;
  private readonly gitManager: GitSandboxManager;
  private readonly tirionWorker: SupervisedTirionWorker;
  private readonly sonarClient: SonarQubeCertifierClient;
  private readonly memoryVault: SlipstreamMemoryVault;

  private paused = false;
  private stopRequested = false;
  private activeRole: ShiftTelemetrySnapshot["activeAgentRole"] = "idle";
  private currentTargetId: string | undefined;
  private currentStepLabel = "Initializing night shift";
  private shadowCursor: { completed: number; total: number } | undefined;
  private recoveredFromCrash = false;
  private lastRecoveryMessage: string | undefined;
  private shiftId = `shift-${new Date().toISOString().slice(0, 10)}`;
  private startedAt = new Date().toISOString();
  private epoch = 1;
  private records = new Map<string, TargetShiftRecord>();
  private heartbeatTimer: NodeJS.Timeout | undefined;

  constructor(config: OrchestratorConfig, logger?: ShiftLogger) {
    this.config = config;
    const runsDir = resolve(config.runsDir);
    mkdirSync(runsDir, { recursive: true });
    this.logger = logger ?? new ShiftLogger(runsDir);
    this.gitManager = new GitSandboxManager(config.repoRoot, config.targetRepoPath);
    this.tirionWorker = new SupervisedTirionWorker({
      subagentStorePath: join(runsDir, "subagent-sessions.json"),
      sandboxRoot: join(runsDir, "subagent-sandbox")
    });
    this.sonarClient = new SonarQubeCertifierClient();
    this.memoryVault = new SlipstreamMemoryVault(join(runsDir, "omega-memory.json"));
  }

  private stateFilePath(): string {
    return join(this.logger.runsDir, "shift-state.json");
  }

  private checkpointDir(): string {
    return join(this.logger.runsDir, "checkpoints");
  }

  private persistState(cleanExit = false): void {
    const payload: PersistedTargetsState = {
      shiftId: this.shiftId,
      startedAt: this.startedAt,
      lastPid: process.pid,
      cleanExit,
      epoch: this.epoch,
      records: Object.fromEntries(this.records.entries())
    };
    const targetFile = this.stateFilePath();
    const tmpFile = `${targetFile}.${process.pid}.tmp`;
    writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmpFile, targetFile);
    this.logger.saveTelemetry(this.snapshot());
  }

  snapshot(): ShiftTelemetrySnapshot {
    const list = [...this.records.values()];
    const certified = list.filter((r) => r.phase === "S6_CERTIFIED_PR");
    const rolledBack = list.filter((r) => r.phase === "S6_ROLLED_BACK");
    const edgeCrashesHardened = list.reduce(
      (acc, r) =>
        acc + (r.shadowReport?.edgeCrashesFound.filter((e) => e.fixedInCandidate).length ?? 0),
      0
    );
    const sonarRepairsSucceeded = list.filter(
      (r) => r.phase === "S6_CERTIFIED_PR" && r.sonarHistory.length > 1
    ).length;
    const cumulativeMonthlyUsdSaved = Number(
      certified
        .reduce((acc, r) => acc + (r.costImpact?.estimatedMonthlyUsdSaved ?? 0), 0)
        .toFixed(2)
    );
    const totalTirionTokensSaved = list.reduce(
      (acc, r) =>
        acc + r.tirionReceipts.reduce((s, tr) => s + tr.usage.estimatedSavedTokens, 0),
      0
    );

    let currentStatus: ShiftTelemetrySnapshot["status"] = "running";
    if (this.paused) {
      currentStatus = "paused";
    } else if (this.activeRole === "idle") {
      currentStatus = "completed";
    }

    return {
      shiftId: this.shiftId,
      pid: process.pid,
      startedAt: this.startedAt,
      lastHeartbeatAt: new Date().toISOString(),
      epoch: this.epoch,
      status: currentStatus,
      activeAgentRole: this.activeRole,
      ...(this.currentTargetId ? { currentTargetId: this.currentTargetId } : {}),
      currentStepLabel: this.currentStepLabel,
      ...(this.shadowCursor ? { shadowCursor: this.shadowCursor } : {}),
      recoveredFromCrash: this.recoveredFromCrash,
      ...(this.lastRecoveryMessage ? { lastRecoveryMessage: this.lastRecoveryMessage } : {}),
      targets: list,
      totals: {
        certifiedCount: certified.length,
        rolledBackCount: rolledBack.length,
        edgeCrashesHardened,
        sonarRepairsSucceeded,
        cumulativeMonthlyUsdSaved,
        totalTirionTokensSaved
      }
    };
  }

  async pauseShift(): Promise<void> {
    this.paused = true;
    await this.tirionWorker.cancelActiveRun("Paused by operator from Phone Pocket HUD");
    this.logger.log("system", "shift paused from Pocket HUD control");
    this.persistState(false);
  }

  resumeShift(): void {
    this.paused = false;
    this.logger.log("system", "shift resumed from Pocket HUD control");
    this.persistState(false);
  }

  requestStop(): void {
    this.stopRequested = true;
    this.paused = false;
  }

  private async waitIfPaused(): Promise<void> {
    while (this.paused && !this.stopRequested) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (this.config.demoPaceMs && this.config.demoPaceMs > 0) {
      await new Promise((r) => setTimeout(r, this.config.demoPaceMs));
    }
  }

  private hydrateOrRecoverState(targets: readonly TargetModuleDescriptor[]): void {
    const stateFile = this.stateFilePath();
    if (existsSync(stateFile)) {
      const saved = JSON.parse(readFileSync(stateFile, "utf8")) as PersistedTargetsState;
      this.shiftId = saved.shiftId;
      this.startedAt = saved.startedAt;
      this.epoch = saved.epoch;
      for (const [k, rec] of Object.entries(saved.records)) {
        this.records.set(k, rec);
      }

      if (!saved.cleanExit) {
        this.recoveredFromCrash = true;
        const interrupted = [...this.records.values()].find(
          (r) =>
            r.phase !== "S6_CERTIFIED_PR" &&
            r.phase !== "S6_ROLLED_BACK" &&
            r.phase !== "S6_CLEAN_NOOP" &&
            r.stepNumber > 1
        );
        const cp = interrupted
          ? readTargetCheckpoint(this.checkpointDir(), this.epoch, interrupted.target.id)
          : undefined;
        const resumeStep = cp
          ? cp.checkpoint.completedNodeIds.length + 1
          : (interrupted?.stepNumber ?? 2);
        const targetLabel = interrupted ? interrupted.target.id : "queue";
        this.lastRecoveryMessage = `picked up again from ${targetLabel} · step ${resumeStep} of 6 (previous pid ${saved.lastPid} stopped unexpectedly)`;
        this.logger.log("system", `process stopped unexpectedly (pid ${saved.lastPid})`);
        this.logger.log("system", this.lastRecoveryMessage, interrupted?.target.id);
      }
    }

    for (const target of targets) {
      if (!this.records.has(target.id)) {
        this.records.set(target.id, {
          target,
          epoch: this.epoch,
          phase: "S1_DISCOVERED",
          stepNumber: 1,
          totalSteps: 6,
          tirionReceipts: [],
          sonarHistory: [],
          updatedAt: new Date().toISOString()
        });
      }
    }
    this.persistState(false);
  }

  private setStepContext(role: SlipstreamAgentRole, targetId: string, label: string): void {
    this.activeRole = role;
    this.currentTargetId = targetId;
    this.currentStepLabel = label;
    this.persistState(false);
  }

  async runNightShift(): Promise<ShiftTelemetrySnapshot> {
    const { targets, seedsByTarget } = loadTargetManifest(this.config.targetRepoPath);
    const society = await openSlipstreamSociety(join(this.logger.runsDir, "society"));
    this.hydrateOrRecoverState(targets);

    this.heartbeatTimer = setInterval(() => {
      this.logger.saveTelemetry(this.snapshot());
    }, 1000);

    const shiftDeadline =
      this.config.continuousDurationMs !== undefined
        ? Date.now() + this.config.continuousDurationMs
        : undefined;
    const maxEpochs = this.config.maxEpochs ?? 1;

    try {
      await society.assignAndRun(
        "cartographer",
        `Discover targets in ${this.config.targetRepoPath}`,
        `targets:${targets.length}`,
        async () => {
          const priorWins = await this.memoryVault.recallEndorsedInsights("Certified optimization", 5);
          this.logger.log(
            "cartographer",
            `${targets.length} service modules mapped (${priorWins.length} prior procedural memories recalled)`
          );
        }
      );

      let keepRunning = true;
      while (keepRunning && !this.stopRequested) {
        await this.runSingleEpoch(society, targets, seedsByTarget);

        const withinDuration = shiftDeadline !== undefined && Date.now() < shiftDeadline;
        const withinMaxEpochs = this.epoch < maxEpochs;
        if (withinDuration || withinMaxEpochs) {
          this.epoch += 1;
          this.logger.log(
            "system",
            `advancing to deep soak epoch ${this.epoch} for extended scale & drift verification`
          );
          for (const target of targets) {
            this.records.set(target.id, {
              target,
              epoch: this.epoch,
              phase: "S1_DISCOVERED",
              stepNumber: 1,
              totalSteps: 6,
              tirionReceipts: [],
              sonarHistory: [],
              updatedAt: new Date().toISOString()
            });
          }
          this.persistState(false);
        } else {
          keepRunning = false;
        }
      }

      this.activeRole = "idle";
      this.currentStepLabel = "Morning handover ready";
      this.shadowCursor = undefined;
      this.persistState(true);

      const finalSnapshot = this.snapshot();
      const reportPath = join(this.logger.runsDir, "morning-report.md");
      const bundle = buildMorningBriefing(finalSnapshot, reportPath);
      await dispatchMorningWebhookIfConfigured(process.env.MORNING_WEBHOOK_URL, bundle);
      this.logger.log("report", `morning report generated (${bundle.headline})`);
      return finalSnapshot;
    } finally {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
      }
      this.tirionWorker.dispose();
      await society.stop();
    }
  }

  private async runSingleEpoch(
    society: Awaited<ReturnType<typeof openSlipstreamSociety>>,
    targets: readonly TargetModuleDescriptor[],
    seedsByTarget: Readonly<Record<string, Record<string, unknown>[]>>
  ): Promise<void> {
    const scaleSizes =
      this.config.benchmarkSizes ??
      (this.epoch === 1 ? [30, 120, 450, 1100, 2200] : [50, 200, 750, 1600, 3000]);
    const payloadCount = this.config.shadowPayloadCount ?? 1000;
    const maxSonarRepairs = this.config.maxSonarRepairs ?? 2;

    for (let idx = 0; idx < targets.length; idx += 1) {
      if (this.stopRequested) {
        break;
      }
      const target = targets[idx];
      if (!target) {
        continue;
      }
      const record = this.records.get(target.id);
      if (
        record &&
        (record.phase === "S6_CERTIFIED_PR" ||
          record.phase === "S6_ROLLED_BACK" ||
          record.phase === "S6_CLEAN_NOOP")
      ) {
        continue;
      }

      const baselineFile = join(resolve(this.config.targetRepoPath), target.relativeFilePath);
      const sandbox = this.gitManager.prepareCandidateSandbox(
        this.epoch,
        target.id,
        target.relativeFilePath
      );

      await runOrResumeTargetWorkflow({
        checkpointDir: this.checkpointDir(),
        targetId: target.id,
        epoch: this.epoch,
        onSuperstepSaved: (saved) => {
          if (
            this.config.stopAfterSuperstep?.targetId === target.id &&
            saved.checkpoint.completedNodeIds.includes(this.config.stopAfterSuperstep.step)
          ) {
            process.kill(process.pid, "SIGKILL");
          }
        },
        handlers: {
          profileBaseline: async () => {
            await this.waitIfPaused();
            this.setStepContext(
              "wind-tunnel-profiler",
              target.id,
              `Target ${idx + 1}/${targets.length} · Step 2/6: Wind-Tunnel Big-O profiling`
            );
            const profile = await society.assignAndRun(
              "wind-tunnel-profiler",
              `Profile ${target.exportName} across N=${scaleSizes.join(",")}`,
              `profile:${target.id}`,
              () =>
                runEmpiricalWindTunnel({
                  moduleFilePath: baselineFile,
                  exportName: target.exportName,
                  sizes: scaleSizes,
                  label: target.exportName
                })
            );

            const rec = this.records.get(target.id)!;
            rec.baselineProfile = profile;
            rec.phase = "S2_PROFILED";
            rec.stepNumber = 2;
            rec.updatedAt = new Date().toISOString();
            this.logger.log(
              "profiler",
              `${target.id}: fitted ${profile.detectedClass} (peak P99=${profile.points.at(-1)?.p99Ms ?? 0}ms, R²=${profile.rSquared})`,
              target.id
            );
            this.persistState(false);
            return { detectedClass: profile.detectedClass, isBottleneck: profile.isBottleneck };
          },

          invokeTirionPatch: async () => {
            await this.waitIfPaused();
            const rec = this.records.get(target.id)!;
            this.setStepContext(
              "pit-crew-lead",
              target.id,
              `Target ${idx + 1}/${targets.length} · Step 3/6: Supervised Tirion CLI refactor`
            );
            this.gitManager.resetCandidateFileToBaseline(sandbox, target.relativeFilePath);

            const receipt = await society.assignAndRun(
              "pit-crew-lead",
              `Invoke Tirion CLI on ${target.relativeFilePath}`,
              `tirion:${target.id}`,
              () =>
                this.tirionWorker.runRefactorOrRepair({
                  candidateDir: sandbox.sandboxRoot,
                  relativeFilePath: target.relativeFilePath,
                  exportName: target.exportName,
                  baselineProfile: rec.baselineProfile!
                })
            );

            rec.tirionReceipts.push(receipt);
            rec.phase = "S3_PATCHED";
            rec.stepNumber = 3;
            rec.updatedAt = new Date().toISOString();
            this.logger.log(
              "tirion",
              `${target.id} [${receipt.sessionId}]: ${receipt.summaryText}`,
              target.id
            );
            this.persistState(false);
            return { sessionId: receipt.sessionId, outcome: receipt.outcome };
          },

          verifyShadowParity: async () => {
            await this.waitIfPaused();
            const rec = this.records.get(target.id)!;
            this.setStepContext(
              "shadow-twin",
              target.id,
              `Target ${idx + 1}/${targets.length} · Step 4/6: Differential Shadow Replay (${payloadCount} payloads)`
            );

            const cursorPath = join(
              this.checkpointDir(),
              `shadow-cursor-e${this.epoch}-${target.id}.json`
            );
            const seeds = seedsByTarget[target.id] ?? [];

            const { report, resumedFromBatchCursor } = await society.assignAndRun(
              "shadow-twin",
              `Replay ${payloadCount} shadow payloads for ${target.id}`,
              `shadow:${target.id}`,
              () =>
                runDifferentialShadowReplay({
                  baselineFilePath: baselineFile,
                  candidateFilePath: sandbox.candidateFilePath,
                  exportName: target.exportName,
                  seedFixtures: seeds,
                  totalPayloads: payloadCount,
                  batchSize: Math.max(50, Math.floor(payloadCount / 5)),
                  cursorFilePath: cursorPath,
                  ...(this.config.demoPaceMs ? { batchDelayMs: Math.floor(this.config.demoPaceMs / 3) } : {}),
                  onBatchProgress: async (completed, total) => {
                    this.shadowCursor = { completed, total };
                    this.currentStepLabel = `Target ${idx + 1}/${targets.length} · Step 4/6: Shadow Replay [${completed}/${total}]`;
                    this.persistState(false);
                    await this.waitIfPaused();
                  }
                })
            );

            if (resumedFromBatchCursor > 0) {
              this.logger.log(
                "shadow",
                `${target.id}: resumed shadow replay from saved cursor ${resumedFromBatchCursor}/${payloadCount} without repeating earlier batches`,
                target.id
              );
            }

            const candidateProfile = await runEmpiricalWindTunnel({
              moduleFilePath: sandbox.candidateFilePath,
              exportName: target.exportName,
              sizes: scaleSizes,
              label: `${target.exportName}:candidate`
            });

            rec.shadowReport = report;
            rec.candidateProfile = candidateProfile;
            rec.costImpact = estimateCloudCostImpact(
              rec.baselineProfile!,
              candidateProfile,
              target.dailyRequestsEstimate
            );
            rec.phase = "S4_SHADOW_VERIFIED";
            rec.stepNumber = 4;
            rec.updatedAt = new Date().toISOString();
            this.shadowCursor = undefined;

            const fixedCrashes = report.edgeCrashesFound.filter((c) => c.fixedInCandidate).length;
            this.logger.log(
              "shadow",
              `${target.id}: parity ${report.parityPct}% (${report.mismatches.length} mismatches, ${fixedCrashes} edge crashes hardened) · ${rec.costImpact.speedupFactor}x speedup (${rec.costImpact.baselineP99Ms}ms -> ${rec.costImpact.candidateP99Ms}ms)`,
              target.id
            );
            this.persistState(false);
            return { passedParity: report.passedParity, speedup: rec.costImpact.speedupFactor };
          },

          certifySonarAndFinalize: async () => {
            await this.waitIfPaused();
            const rec = this.records.get(target.id)!;
            this.setStepContext(
              "sonar-certifier",
              target.id,
              `Target ${idx + 1}/${targets.length} · Step 5/6: SonarQube Quality Gate & Branch Certification`
            );

            // Gate 1: Differential Shadow Parity must be 100.0%
            if (!rec.shadowReport?.passedParity) {
              const firstMismatch = rec.shadowReport?.mismatches[0];
              const reproFile = rec.shadowReport
                ? saveFailingReproArtifact(this.logger.runsDir, target.id, rec.shadowReport)
                : undefined;
              const reason = `Shadow Twin caught output mismatch on payload #${firstMismatch?.payloadIndex ?? 0} (${firstMismatch?.mutationKind ?? "shadow"}): baseline ${firstMismatch?.baselineSample ?? ""} vs candidate ${firstMismatch?.candidateSample ?? ""}`;

              this.gitManager.discardCandidateSandbox(sandbox);
              const qRecord = await this.memoryVault.quarantineFailedAttempt({
                targetId: target.id,
                gitSha: this.gitManager.currentHeadSha(),
                reason,
                ...(firstMismatch ? { failingPayloadIndex: firstMismatch.payloadIndex } : {}),
                ...(firstMismatch ? { payloadPreview: firstMismatch.payloadPreview } : {})
              });

              rec.rollbackReason = reason;
              rec.quarantineMemoryId = qRecord.id;
              rec.phase = "S6_ROLLED_BACK";
              rec.stepNumber = 6;
              rec.updatedAt = new Date().toISOString();
              this.logger.log(
                "rollback",
                `${target.id}: AUTO-REVERTED — ${reason}${reproFile ? ` (saved repro)` : ""}`,
                target.id
              );
              this.persistState(false);
              return { finalPhase: rec.phase };
            }

            // Gate 2: SonarQube Cloud Quality Gate (with closed-loop `tirion --resume` self-healing!)
            let sonarReport = await society.assignAndRun(
              "sonar-certifier",
              `Run SonarQube gate on ${target.relativeFilePath}`,
              `sonar:${target.id}`,
              () =>
                this.sonarClient.certifyCandidateFiles(
                  [
                    {
                      relativePath: target.relativeFilePath,
                      absolutePath: sandbox.candidateFilePath
                    }
                  ],
                  sandbox.branchName
                )
            );
            rec.sonarHistory.push(sonarReport);

            let repairTurn = 0;
            while (sonarReport.qualityGateStatus === "FAILED" && repairTurn < maxSonarRepairs) {
              repairTurn += 1;
              const lastSessionId = rec.tirionReceipts.at(-1)?.sessionId;
              const topIssue = sonarReport.issues[0];
              this.logger.log(
                "sonarqube",
                `${target.id}: quality gate FAILED (${topIssue?.rule ?? "smell"}: ${topIssue?.message ?? ""}) — resuming Tirion session ${lastSessionId ?? "new"} (attempt ${repairTurn}/${maxSonarRepairs})`,
                target.id
              );

              this.setStepContext(
                "pit-crew-lead",
                target.id,
                `Target ${idx + 1}/${targets.length} · Step 5/6: Tirion --resume repairing SonarQube ${topIssue?.rule ?? "issue"}`
              );

              const repairReceipt = await this.tirionWorker.runRefactorOrRepair({
                candidateDir: sandbox.sandboxRoot,
                relativeFilePath: target.relativeFilePath,
                exportName: target.exportName,
                baselineProfile: rec.baselineProfile!,
                ...(lastSessionId ? { resumeSessionId: lastSessionId } : {}),
                sonarFailure: sonarReport
              });
              rec.tirionReceipts.push(repairReceipt);
              this.logger.log(
                "tirion",
                `${target.id} [--resume ${repairReceipt.sessionId}]: ${repairReceipt.summaryText}`,
                target.id
              );

              // Re-verify 100% shadow parity & speedup after Sonar repair!
              const reShadow = await runDifferentialShadowReplay({
                baselineFilePath: baselineFile,
                candidateFilePath: sandbox.candidateFilePath,
                exportName: target.exportName,
                seedFixtures: seedsByTarget[target.id] ?? [],
                totalPayloads: payloadCount,
                batchSize: payloadCount,
                cursorFilePath: join(
                  this.checkpointDir(),
                  `shadow-repair-e${this.epoch}-${target.id}.json`
                )
              });
              const reProfile = await runEmpiricalWindTunnel({
                moduleFilePath: sandbox.candidateFilePath,
                exportName: target.exportName,
                sizes: scaleSizes,
                label: `${target.exportName}:repaired`
              });
              rec.shadowReport = reShadow.report;
              rec.candidateProfile = reProfile;
              rec.costImpact = estimateCloudCostImpact(
                rec.baselineProfile!,
                reProfile,
                target.dailyRequestsEstimate
              );

              sonarReport = await this.sonarClient.certifyCandidateFiles(
                [
                  {
                    relativePath: target.relativeFilePath,
                    absolutePath: sandbox.candidateFilePath
                  }
                ],
                sandbox.branchName
              );
              rec.sonarHistory.push(sonarReport);
            }

            if (sonarReport.qualityGateStatus !== "PASSED" || !rec.shadowReport.passedParity) {
              const reason = `SonarQube Quality Gate remained FAILED after ${repairTurn} repair attempt(s)`;
              this.gitManager.discardCandidateSandbox(sandbox);
              const qRecord = await this.memoryVault.quarantineFailedAttempt({
                targetId: target.id,
                gitSha: this.gitManager.currentHeadSha(),
                reason
              });
              rec.rollbackReason = reason;
              rec.quarantineMemoryId = qRecord.id;
              rec.phase = "S6_ROLLED_BACK";
              rec.stepNumber = 6;
              rec.updatedAt = new Date().toISOString();
              this.logger.log("rollback", `${target.id}: AUTO-REVERTED — ${reason}`, target.id);
              this.persistState(false);
              return { finalPhase: rec.phase };
            }

            rec.phase = "S5_SONAR_CERTIFIED";
            rec.stepNumber = 5;
            this.logger.log("sonarqube", `${target.id}: quality gate PASSED (0 issues, 0 hotspots)`, target.id);

            const published = this.gitManager.publishCertifiedBranch(
              sandbox,
              target.relativeFilePath,
              `perf(${target.id}): refactor ${rec.baselineProfile?.detectedClass} -> ${rec.candidateProfile?.detectedClass} (${rec.costImpact?.speedupFactor}x faster, SonarQube PASSED)`
            );
            this.gitManager.discardCandidateSandbox(sandbox);

            await this.memoryVault.recordCertifiedWin({
              targetId: target.id,
              gitSha: published.commitSha,
              baselineClass: rec.baselineProfile?.detectedClass ?? "O(n^2)",
              candidateClass: rec.candidateProfile?.detectedClass ?? "O(n)",
              speedupFactor: rec.costImpact?.speedupFactor ?? 1,
              summary: rec.tirionReceipts.at(-1)?.summaryText ?? "Certified refactor"
            });

            rec.branchName = published.branchName;
            rec.commitSha = published.commitSha;
            rec.phase = "S6_CERTIFIED_PR";
            rec.stepNumber = 6;
            rec.updatedAt = new Date().toISOString();
            this.persistState(false);
            return { finalPhase: rec.phase, branchName: published.branchName };
          }
        }
      });
    }
  }
}
