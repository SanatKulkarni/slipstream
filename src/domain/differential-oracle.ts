import type { EdgeCrashFinding, ShadowMismatch, ShadowReplayReport } from "./types.ts";

const PII_KEYS = new Set(["email", "phone", "ssn", "cardNumber", "authorization", "token", "password"]);

/**
 * Scrubs sensitive fields from recorded trace payloads before persisting logs or repro fixtures.
 */
export function scrubPayloadPii(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubPayloadPii(item));
  }
  const clean: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    clean[key] = PII_KEYS.has(key) ? "[REDACTED]" : scrubPayloadPii(entry);
  }
  return clean;
}

/**
 * Produces a canonical JSON serialization with sorted object keys so structural equality checks
 * are immune to property insertion order while remaining exact on numbers, strings, and arrays.
 */
export function canonicalizeValue(value: unknown): string {
  if (value === undefined) {
    return '"__undefined__"';
  }
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && Number.isNaN(value)) {
      return '"__NaN__"';
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort((a, b) => a.localeCompare(b));
  const pairs = sortedKeys.map((k) => `${JSON.stringify(k)}:${canonicalizeValue(record[k])}`);
  return `{${pairs.join(",")}}`;
}

export interface SingleShadowExecutionOutcome {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly errorMessage?: string;
}

export interface ShadowComparisonPair {
  readonly index: number;
  readonly mutationKind: string;
  readonly payload: unknown;
  readonly baseline: SingleShadowExecutionOutcome;
  readonly candidate: SingleShadowExecutionOutcome;
}

function previewString(value: unknown, maxLen = 140): string {
  const raw = typeof value === "string" ? value : canonicalizeValue(scrubPayloadPii(value));
  return raw.length <= maxLen ? raw : `${raw.slice(0, maxLen - 3)}...`;
}

/**
 * Evaluates differential parity across baseline (`main`) and candidate executions.
 * - Any input where `main` succeeded MUST produce an identical canonical value in `candidate`.
 * - Any input where `main` threw an unhandled exception is logged as an EdgeCrashFinding
 *   (and marked `fixedInCandidate: true` if `candidate` handled it cleanly without throwing).
 */
export function evaluateDifferentialShadowPairs(
  pairs: readonly ShadowComparisonPair[],
  totalExpected = pairs.length
): ShadowReplayReport {
  const mismatches: ShadowMismatch[] = [];
  const edgeCrashesFound: EdgeCrashFinding[] = [];
  let validBaselineCount = 0;
  let parityMatches = 0;

  for (const pair of pairs) {
    if (!pair.baseline.ok) {
      edgeCrashesFound.push({
        payloadIndex: pair.index,
        mutationKind: pair.mutationKind,
        errorMessage: pair.baseline.errorMessage ?? "Unhandled baseline error",
        fixedInCandidate: pair.candidate.ok,
        payloadPreview: previewString(pair.payload)
      });
      continue;
    }

    validBaselineCount += 1;
    if (!pair.candidate.ok) {
      mismatches.push({
        payloadIndex: pair.index,
        mutationKind: pair.mutationKind,
        reason: `Candidate threw error on valid baseline input: ${pair.candidate.errorMessage ?? "unknown"}`,
        baselineSample: previewString(pair.baseline.value),
        candidateSample: `ERROR(${pair.candidate.errorMessage ?? "unknown"})`,
        payloadPreview: previewString(pair.payload)
      });
      continue;
    }

    const baseCanonical = canonicalizeValue(pair.baseline.value);
    const candCanonical = canonicalizeValue(pair.candidate.value);
    if (baseCanonical === candCanonical) {
      parityMatches += 1;
    } else {
      mismatches.push({
        payloadIndex: pair.index,
        mutationKind: pair.mutationKind,
        reason: "Output value diverged from baseline main branch",
        baselineSample: previewString(pair.baseline.value),
        candidateSample: previewString(pair.candidate.value),
        payloadPreview: previewString(pair.payload)
      });
    }
  }

  const parityPct =
    validBaselineCount === 0
      ? 100
      : Number(((parityMatches / validBaselineCount) * 100).toFixed(2));

  return {
    totalPayloads: totalExpected,
    completedPayloads: pairs.length,
    parityMatches,
    parityPct,
    mismatches,
    edgeCrashesFound,
    passedParity: mismatches.length === 0
  };
}
