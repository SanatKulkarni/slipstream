import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  echoModel,
  gatewayModel,
  inputStep,
  outputStep,
  toolStep,
  type ToolDefinition
} from "@future-agi/omega-core";
import { traced } from "@future-agi/omega-sdk";

export interface SavedWorkflowCheckpoint {
  readonly workflowRunId: string;
  readonly targetId: string;
  readonly epoch: number;
  readonly savedAt: string;
  readonly checkpoint: {
    readonly phase: string;
    readonly superstep: number;
    readonly completedNodeIds: readonly string[];
    readonly nextNodeIds: readonly string[];
    readonly state: {
      readonly input: Record<string, unknown>;
    };
  };
}

export interface TargetPipelineHandlers {
  readonly profileBaseline: (targetId: string, epoch: number) => Promise<Record<string, unknown>>;
  readonly invokeTirionPatch: (targetId: string, epoch: number) => Promise<Record<string, unknown>>;
  readonly verifyShadowParity: (targetId: string, epoch: number) => Promise<Record<string, unknown>>;
  readonly certifySonarAndFinalize: (targetId: string, epoch: number) => Promise<Record<string, unknown>>;
}

function selectOmegaModel() {
  if (process.env.OMEGA_MODEL_API_KEY && process.env.OMEGA_MODEL_BASE_URL) {
    return gatewayModel();
  }
  return echoModel("slipstream-briefing-synthesizer");
}

function buildTargetWorkflow(modelId: string) {
  return defineWorkflow({
    id: "slipstream-target-wind-tunnel",
    name: "Slipstream Target Wind-Tunnel & Shadow Certification",
    steps: [
      inputStep(),
      toolStep("profile_baseline", "profile_baseline", {
        arguments: { targetId: "{{input.targetId}}", epoch: "{{input.epoch}}" }
      }),
      toolStep("tirion_refactor", "tirion_refactor", {
        arguments: { targetId: "{{input.targetId}}", epoch: "{{input.epoch}}" }
      }),
      toolStep("shadow_verify", "shadow_verify", {
        arguments: { targetId: "{{input.targetId}}", epoch: "{{input.epoch}}" }
      }),
      toolStep("sonar_certify", "sonar_certify", {
        arguments: { targetId: "{{input.targetId}}", epoch: "{{input.epoch}}" }
      }),
      agentStep(
        "handover_note",
        {
          id: "handover-writer",
          name: "Morning Handover Summarizer",
          instructions:
            "Summarize the Wind-Tunnel speedup, Shadow Twin parity percentage, and SonarQube Quality Gate outcome in one crisp handover sentence.",
          model: modelId,
          tools: []
        },
        {
          input:
            "Target {{input.targetId}} epoch {{input.epoch}} completed with outcome {{nodes.sonar_certify.content.finalPhase}}."
        }
      ),
      outputStep("final", { inputFrom: "nodes.sonar_certify.content" })
    ]
  }).workflow;
}

function createWorkflowTools(handlers: TargetPipelineHandlers): ToolDefinition[] {
  const inputSchema = {
    type: "object",
    properties: {
      targetId: { type: "string" },
      epoch: { type: "number" }
    },
    required: ["targetId", "epoch"]
  };

  return [
    {
      name: "profile_baseline",
      description: "Runs N=10..5000 Wind-Tunnel scaling benchmarks on main baseline",
      inputSchema,
      execute: traced(
        async (args: Record<string, unknown>) =>
          handlers.profileBaseline(String(args.targetId), Number(args.epoch)),
        { name: "tool.profile_baseline", kind: "tool" }
      )
    },
    {
      name: "tirion_refactor",
      description: "Delegates hotspot refactor to headless Tirion CLI in isolated worktree",
      inputSchema,
      execute: traced(
        async (args: Record<string, unknown>) =>
          handlers.invokeTirionPatch(String(args.targetId), Number(args.epoch)),
        { name: "tool.tirion_refactor", kind: "tool" }
      )
    },
    {
      name: "shadow_verify",
      description: "Replays 1,000 mutated shadow payloads across main and candidate branches",
      inputSchema,
      execute: traced(
        async (args: Record<string, unknown>) =>
          handlers.verifyShadowParity(String(args.targetId), Number(args.epoch)),
        { name: "tool.shadow_verify", kind: "tool" }
      )
    },
    {
      name: "sonar_certify",
      description: "Verifies SonarQube Quality Gate, loops Tirion repairs if needed, or rolls back",
      inputSchema,
      execute: traced(
        async (args: Record<string, unknown>) =>
          handlers.certifySonarAndFinalize(String(args.targetId), Number(args.epoch)),
        { name: "tool.sonar_certify", kind: "tool" }
      )
    }
  ] as unknown as ToolDefinition[];
}

export function targetCheckpointPath(checkpointDir: string, epoch: number, targetId: string): string {
  return join(checkpointDir, `epoch-${epoch}-${targetId}.checkpoint.json`);
}

export function readTargetCheckpoint(
  checkpointDir: string,
  epoch: number,
  targetId: string
): SavedWorkflowCheckpoint | undefined {
  const filePath = targetCheckpointPath(checkpointDir, epoch, targetId);
  if (!existsSync(filePath)) {
    return undefined;
  }
  return JSON.parse(readFileSync(filePath, "utf8")) as SavedWorkflowCheckpoint;
}

/**
 * Executes or resumes the 6-superstep Omega workflow for a single target module (Cookbook 39).
 * Each superstep writes an atomic write-ahead checkpoint (`tmp` -> `renameSync`) before the next
 * superstep starts, guaranteeing zero repeated supersteps after `SIGKILL`.
 */
export async function runOrResumeTargetWorkflow(options: {
  readonly checkpointDir: string;
  readonly targetId: string;
  readonly epoch: number;
  readonly handlers: TargetPipelineHandlers;
  readonly onSuperstepSaved?: (saved: SavedWorkflowCheckpoint) => void;
}): Promise<{ resumedFromSuperstep?: number; status: string; output: unknown }> {
  mkdirSync(options.checkpointDir, { recursive: true });
  const cpPath = targetCheckpointPath(options.checkpointDir, options.epoch, options.targetId);
  const historyPath = join(options.checkpointDir, "checkpoints.jsonl");
  const model = selectOmegaModel();
  const workflow = buildTargetWorkflow(model.id);

  const tools = new ToolRegistry();
  for (const tool of createWorkflowTools(options.handlers)) {
    tools.register(tool);
  }

  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(model)
  });

  const onEvent = (event: {
    kind: string;
    workflowRunId?: string;
    checkpoint?: SavedWorkflowCheckpoint["checkpoint"];
  }) => {
    if (event.kind !== "workflow.checkpointed" || !event.checkpoint) {
      return;
    }
    const payload: SavedWorkflowCheckpoint = {
      workflowRunId: event.workflowRunId ?? "slipstream-run",
      targetId: options.targetId,
      epoch: options.epoch,
      savedAt: new Date().toISOString(),
      checkpoint: event.checkpoint
    };
    const tmpFile = `${cpPath}.${process.pid}.tmp`;
    writeFileSync(tmpFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tmpFile, cpPath);
    appendFileSync(
      historyPath,
      `${JSON.stringify({
        targetId: options.targetId,
        epoch: options.epoch,
        phase: event.checkpoint.phase,
        superstep: event.checkpoint.superstep,
        completed: event.checkpoint.completedNodeIds,
        next: event.checkpoint.nextNodeIds,
        savedAt: payload.savedAt
      })}\n`,
      "utf8"
    );
    options.onSuperstepSaved?.(payload);
  };

  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [
      {
        id: "handover-writer",
        name: "Morning Handover Summarizer",
        instructions: "Summarize target verification results concisely.",
        model: model.id,
        tools: []
      }
    ],
    onEvent: onEvent as never
  });

  const existing = readTargetCheckpoint(options.checkpointDir, options.epoch, options.targetId);
  if (existing && existing.checkpoint.phase !== "completed" && existing.checkpoint.nextNodeIds.length > 0) {
    const resumed = await runner.resume(
      workflow,
      { input: existing.checkpoint.state.input as Record<string, string | number> },
      { checkpoint: existing.checkpoint as never }
    );
    return {
      resumedFromSuperstep: existing.checkpoint.superstep,
      status: resumed.status,
      output: resumed.output
    };
  }

  const fresh = await runner.run(workflow, {
    input: { targetId: options.targetId, epoch: options.epoch }
  });
  return {
    status: fresh.status,
    output: fresh.output
  };
}
