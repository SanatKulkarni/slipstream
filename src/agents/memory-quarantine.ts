import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  FileMemoryStore,
  MEMORY_QUARANTINE_METADATA_KEY,
  MEMORY_QUARANTINE_TAG,
  clampQuarantinedImportance,
  createMemoryRecord,
  isQuarantinedMemoryRecord,
  memoryQuarantineVerdict,
  type MemoryRecord
} from "@future-agi/omega-memory";

export interface QuarantinedRollbackNote {
  readonly targetId: string;
  readonly gitSha: string;
  readonly reason: string;
  readonly failingPayloadIndex?: number;
  readonly payloadPreview?: string;
}

export interface CertifiedOptimizationMemory {
  readonly targetId: string;
  readonly gitSha: string;
  readonly baselineClass: string;
  readonly candidateClass: string;
  readonly speedupFactor: number;
  readonly summary: string;
}

/**
 * Durable cross-shift memory backed by `@future-agi/omega-memory` (`FileMemoryStore`).
 * - Verified optimizations are stored as endorsed global procedural memories.
 * - Rolled-back optimizations (failed Shadow Twin parity or SonarQube gate) are stamped with
 *   `memoryQuarantineVerdict` + `clampQuarantinedImportance` so default recall excludes unreviewed
 *   guesses while preserving inspectable quarantine evidence for the 7:00 AM Morning Report.
 */
export class SlipstreamMemoryVault {
  private readonly store: FileMemoryStore;

  constructor(storeFilePath: string) {
    mkdirSync(dirname(storeFilePath), { recursive: true });
    this.store = new FileMemoryStore(storeFilePath);
  }

  async recordCertifiedWin(win: CertifiedOptimizationMemory): Promise<MemoryRecord> {
    const record = createMemoryRecord({
      kind: "procedural",
      scope: "global",
      content: `Certified optimization on ${win.targetId} (${win.baselineClass} -> ${win.candidateClass}, ${win.speedupFactor}x speedup): ${win.summary}`,
      tags: ["slipstream-certified", `target:${win.targetId}`, `sha:${win.gitSha}`],
      importance: 0.85,
      metadata: {
        targetId: win.targetId,
        gitSha: win.gitSha,
        baselineClass: win.baselineClass,
        candidateClass: win.candidateClass,
        speedupFactor: win.speedupFactor
      }
    });
    await this.store.put(record);
    return record;
  }

  async quarantineFailedAttempt(note: QuarantinedRollbackNote): Promise<MemoryRecord> {
    const verdict = memoryQuarantineVerdict({
      reason: "shadow_parity_or_sonar_gate_failed",
      status: note.reason
    });
    const record = createMemoryRecord({
      kind: "episodic",
      scope: "global",
      content: `Rolled back ${note.targetId} at ${note.gitSha}: ${note.reason}`,
      tags: [MEMORY_QUARANTINE_TAG, `target:${note.targetId}`, `sha:${note.gitSha}`],
      importance: clampQuarantinedImportance(0.9),
      metadata: {
        [MEMORY_QUARANTINE_METADATA_KEY]: verdict,
        targetId: note.targetId,
        gitSha: note.gitSha,
        reason: note.reason,
        ...(note.failingPayloadIndex !== undefined
          ? { failingPayloadIndex: note.failingPayloadIndex }
          : {}),
        ...(note.payloadPreview !== undefined ? { payloadPreview: note.payloadPreview } : {})
      }
    });
    await this.store.put(record);
    return record;
  }

  async recallEndorsedInsights(query: string, limit = 10): Promise<MemoryRecord[]> {
    const hits = await this.store.search({
      text: query,
      scopes: ["global"],
      limit
    });
    return hits.map((hit) => hit.record).filter((rec) => !isQuarantinedMemoryRecord(rec));
  }

  async listQuarantinedRollbacks(limit = 25): Promise<MemoryRecord[]> {
    const hits = await this.store.search({
      text: "Rolled back",
      scopes: ["global"],
      includeQuarantined: true,
      tags: [MEMORY_QUARANTINE_TAG],
      limit
    });
    return hits.map((hit) => hit.record).filter((rec) => isQuarantinedMemoryRecord(rec));
  }
}
