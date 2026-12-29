import { mkdirSync } from "node:fs";
import { defineHarness } from "@future-agi/omega-core";

export type SlipstreamAgentRole =
  | "cartographer"
  | "wind-tunnel-profiler"
  | "pit-crew-lead"
  | "shadow-twin"
  | "sonar-certifier";

export const SLIPSTREAM_CREW_SPEC = {
  name: "slipstream-night-crew",
  members: [
    {
      name: "cartographer",
      duty: "discover target modules, routes, and historical baseline state",
      capacity: 2
    },
    {
      name: "wind-tunnel-profiler",
      duty: "run geometric N=10..5000 scaling trials and fit empirical Big-O curves",
      capacity: 2
    },
    {
      name: "pit-crew-lead",
      duty: "supervise headless Tirion CLI subagent sessions in isolated git worktrees",
      capacity: 1
    },
    {
      name: "shadow-twin",
      duty: "replay 1,000 mutated shadow payloads side-by-side against main to verify parity",
      capacity: 2
    },
    {
      name: "sonar-certifier",
      duty: "enforce SonarQube Cloud Quality Gate, loop Tirion repairs, and publish morning handover",
      capacity: 2
    }
  ]
};

export interface GovernedCrewHandle {
  assignAndRun<T>(
    role: SlipstreamAgentRole,
    description: string,
    evidenceTag: string,
    fn: () => Promise<T>
  ): Promise<T>;
  ledgerCount(): number;
  activeLoads(): Record<string, number>;
  stop(): Promise<void>;
}

/**
 * Boots or reattaches the 5-agent governed Omega society (`defineHarness` + `defineSociety`,
 * Omega Cookbook 51). Across crashes and restarts on the same `rootDir`, the society reattaches
 * the recorded member processes and preserves its append-only handoff audit ledger.
 */
export async function openSlipstreamSociety(societyRootDir: string): Promise<GovernedCrewHandle> {
  mkdirSync(societyRootDir, { recursive: true });
  const harness = await defineHarness({
    name: "slipstream-harness",
    rootDir: societyRootDir,
    sandbox: "local"
  }).start();

  const crew = harness.defineSociety(SLIPSTREAM_CREW_SPEC);
  const scheduler = harness.os.society(SLIPSTREAM_CREW_SPEC.name);
  const openStatuses = new Set(["assigned", "accepted", "in_progress"]);

  return {
    async assignAndRun<T>(
      role: SlipstreamAgentRole,
      description: string,
      evidenceTag: string,
      fn: () => Promise<T>
    ): Promise<T> {
      const member = crew.roster().find((m) => m.role === role);
      if (!member) {
        throw new Error(`Unknown Slipstream society member role: ${role}`);
      }
      const assigned = crew.assign(
        { description },
        { memberId: member.process.id, withinCapacity: false }
      );
      scheduler.startAssignment(assigned.workItemId);
      const result = await fn();
      crew.complete(assigned.workItemId, { evidenceRefs: [evidenceTag] });
      return result;
    },

    ledgerCount(): number {
      return crew.ledger().length;
    },

    activeLoads(): Record<string, number> {
      const assignments = scheduler.listAssignments();
      return Object.fromEntries(
        crew.roster().map((member) => [
          member.role ?? "member",
          assignments.filter(
            (a) => a.memberId === member.process.id && openStatuses.has(a.status)
          ).length
        ])
      );
    },

    async stop(): Promise<void> {
      if (typeof harness.stop === "function") {
        await harness.stop();
      }
    }
  };
}
