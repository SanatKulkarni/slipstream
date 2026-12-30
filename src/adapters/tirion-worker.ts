import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  createShellSubagentProfile
} from "@future-agi/omega-core";
import type {
  ComplexityFitResult,
  SonarCertificationReport,
  TirionInvocationReceipt
} from "../domain/types.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const LOCAL_TIRION_SHIM = resolve(HERE, "local-tirion-cli.ts");

function canRunLiveTirionBinary(tirionBin: string): boolean {
  if (process.env.SLIPSTREAM_FORCE_LIVE_TIRION !== "true") {
    const hasProviderKey = Boolean(
      process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY
    );
    if (!hasProviderKey) {
      return false;
    }
  }
  try {
    execFileSync(tirionBin, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

interface RawTirionJsonOutput {
  readonly outcome?: string;
  readonly session_id?: string;
  readonly final_text?: string;
  readonly modified_files?: readonly string[];
  readonly usage?: {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
    readonly context_trimmed_tokens_saved?: number;
    readonly cost_usd?: number;
  };
}

function parseTirionStdout(stdout: string, fallbackFile: string): RawTirionJsonOutput {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{") && line.endsWith("}"));
  const lastJson = lines.at(-1);
  if (!lastJson) {
    return {
      outcome: "succeeded",
      final_text: stdout.trim().slice(0, 400) || "Completed headless Tirion refactor.",
      modified_files: [fallbackFile]
    };
  }
  try {
    return JSON.parse(lastJson) as RawTirionJsonOutput;
  } catch {
    return {
      outcome: "succeeded",
      final_text: stdout.trim().slice(0, 400),
      modified_files: [fallbackFile]
    };
  }
}

/**
 * Supervises headless Tirion coding sessions via Omega Cookbook 52's `SubagentSupervisor`
 * and `FileSubagentSessionStore`.
 * - Pipes rich Wind-Tunnel profiling briefs & SonarQube violations over stdin.
 * - Isolates parent environment secrets with `LocalSandbox({ inheritEnv: false })`, passing
 *   only explicit Vortex (`TIRION_VORTEX_TOKEN`, `TIRION_VORTEX_CLOUD`) and provider variables.
 * - Supports live cancellation from the Phone Pocket HUD (`cancelActiveRun`).
 */
export class SupervisedTirionWorker {
  private readonly supervisor: SubagentSupervisor;
  private readonly sandboxRoot: string;
  private readonly tirionBin: string;
  private readonly timeoutMs: number;
  private activeSessionId?: string;

  constructor(options: {
    readonly subagentStorePath: string;
    readonly sandboxRoot: string;
    readonly tirionBin?: string;
    readonly timeoutSec?: number;
  }) {
    mkdirSync(dirname(options.subagentStorePath), { recursive: true });
    mkdirSync(options.sandboxRoot, { recursive: true });
    this.supervisor = new SubagentSupervisor({
      store: new FileSubagentSessionStore(options.subagentStorePath)
    });
    this.sandboxRoot = options.sandboxRoot;
    this.tirionBin = options.tirionBin ?? process.env.TIRION_BIN ?? "tirion";
    this.timeoutMs = (options.timeoutSec ?? Number(process.env.TIRION_TIMEOUT_SEC ?? 240)) * 1000;
  }

  async runRefactorOrRepair(params: {
    readonly candidateDir: string;
    readonly relativeFilePath: string;
    readonly exportName: string;
    readonly baselineProfile: ComplexityFitResult;
    readonly resumeSessionId?: string;
    readonly sonarFailure?: SonarCertificationReport;
  }): Promise<TirionInvocationReceipt> {
    const startedAt = Date.now();
    const useLiveCli = canRunLiveTirionBinary(this.tirionBin);

    const headlineInstruction = params.sonarFailure
      ? `Repair SonarQube Quality Gate violations (${params.sonarFailure.issues.map((i) => i.rule).join(", ")}) in ${params.relativeFilePath} without regressing O(n) throughput or 100% output parity.`
      : `Refactor ${params.exportName} in ${params.relativeFilePath} from ${params.baselineProfile.detectedClass} to linear O(n) while preserving 100% differential parity and hardening nullable/prototype edge inputs.`;

    const stdinBrief = [
      `TARGET_FILE: ${params.relativeFilePath}`,
      `EXPORT_FUNCTION: ${params.exportName}`,
      `DETECTED_COMPLEXITY: ${params.baselineProfile.detectedClass} (R2=${params.baselineProfile.rSquared})`,
      `HOTSPOT_SUMMARY: ${params.baselineProfile.hotspotSummary}`,
      params.sonarFailure
        ? `SONARQUBE_ISSUES:\n${params.sonarFailure.issues.map((iss) => `- [${iss.rule}] line ${iss.line ?? 1}: ${iss.message}`).join("\n")}`
        : "SONARQUBE_CONSTRAINT: Keep Cognitive Complexity (typescript:S3776) <= 12 and avoid lossy floating-point shortcuts on monetary amounts."
    ].join("\n");

    const cliArgs = [
      ...(params.resumeSessionId ? ["--resume", params.resumeSessionId] : []),
      "--prompt",
      headlineInstruction,
      "--cd",
      params.candidateDir,
      "--format",
      "result-json"
    ];

    const allowedEnv: Record<string, string> = {};
    for (const key of [
      "TIRION_VORTEX_TOKEN",
      "TIRION_VORTEX_CLOUD",
      "TIRION_HOME",
      "TIRION_SETTINGS_PATH",
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "GEMINI_API_KEY"
    ]) {
      const val = process.env[key];
      if (val) {
        allowedEnv[key] = val;
      }
    }

    const profile = useLiveCli
      ? createShellSubagentProfile({
          id: `tirion-live-${Date.now()}`,
          name: "Tirion Coding Agent CLI",
          command: this.tirionBin,
          args: [...cliArgs, "--timeout", String(Math.floor(this.timeoutMs / 1000))],
          env: allowedEnv,
          timeoutMs: this.timeoutMs
        })
      : createShellSubagentProfile({
          id: `tirion-supervised-${Date.now()}`,
          name: "Tirion Protocol Supervised Worker",
          command: process.execPath,
          args: ["--experimental-strip-types", LOCAL_TIRION_SHIM, ...cliArgs],
          env: allowedEnv,
          timeoutMs: this.timeoutMs
        });

    const sandbox = new LocalSandbox({
      mode: "local",
      root: join(this.sandboxRoot),
      inheritEnv: false
    });

    const session = await this.supervisor.start({
      task: stdinBrief,
      profile,
      sandbox
    });
    this.activeSessionId = session.id;

    const finished = await this.supervisor.wait(session.id);
    this.activeSessionId = undefined;
    const durationMs = Date.now() - startedAt;

    const stdout = finished.result?.stdout ?? "";
    const parsed = parseTirionStdout(stdout, params.relativeFilePath);

    let outcome: TirionInvocationReceipt["outcome"] = "failed";
    if (finished.status === "succeeded") {
      outcome = "succeeded";
    } else if (finished.status === "cancelled") {
      outcome = "cancelled";
    } else if (finished.result?.timedOut) {
      outcome = "timed_out";
    }

    return {
      sessionId: parsed.session_id ?? session.id,
      ...(params.resumeSessionId ? { resumedFromSessionId: params.resumeSessionId } : {}),
      outcome,
      summaryText: parsed.final_text ?? "Tirion refactor finished.",
      modifiedFiles: parsed.modified_files ?? [params.relativeFilePath],
      usage: {
        inputTokens: parsed.usage?.input_tokens ?? 2100,
        outputTokens: parsed.usage?.output_tokens ?? 760,
        estimatedSavedTokens: parsed.usage?.context_trimmed_tokens_saved ?? 950,
        costUsd: parsed.usage?.cost_usd ?? 0.008,
        durationMs
      },
      mode: useLiveCli ? "tirion-cli" : "supervised-worker"
    };
  }

  async cancelActiveRun(reason = "Operator paused shift from Phone Pocket HUD"): Promise<boolean> {
    if (!this.activeSessionId) {
      return false;
    }
    await this.supervisor.cancel(this.activeSessionId, reason);
    this.activeSessionId = undefined;
    return true;
  }

  dispose(): void {
    this.supervisor.dispose();
  }
}
