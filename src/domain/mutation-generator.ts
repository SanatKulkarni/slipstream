export type MutationKind =
  | "baseline-replay"
  | "nullable-optional"
  | "unicode-boundary"
  | "duplicate-retry"
  | "currency-split-rounding"
  | "empty-collection"
  | "proto-key-injection"
  | "out-of-order-timestamp";

export interface GeneratedShadowPayload<T = Record<string, unknown>> {
  readonly index: number;
  readonly mutationKind: MutationKind;
  readonly payload: T;
}

/**
 * Deterministic Mulberry32 PRNG (avoids `Math.random()` so shadow runs are 100% reproducible
 * across crash restarts and trigger zero SonarQube S2245 PRNG security hotspots).
 */
export function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const MUTATION_KINDS: readonly MutationKind[] = [
  "baseline-replay",
  "baseline-replay",
  "baseline-replay",
  "nullable-optional",
  "unicode-boundary",
  "duplicate-retry",
  "empty-collection",
  "proto-key-injection",
  "out-of-order-timestamp"
];

function cloneRecord(input: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(input);
}

function applyMutation(
  base: Record<string, unknown>,
  kind: MutationKind,
  index: number,
  nextRand: () => number
): Record<string, unknown> {
  const copy = cloneRecord(base);

  switch (kind) {
    case "nullable-optional":
      return { ...copy, discountCode: null, metadata: null, coupon: undefined };
    case "unicode-boundary":
      return {
        ...copy,
        customerName: "Zoë 👩‍💻 Café — 東京 #00",
        query: "wireless   pro-max\u00A0edition",
        note: "line1\r\nline2\t✓"
      };
    case "duplicate-retry":
      return {
        ...copy,
        idempotencyKey: `idem-dup-${index % 17}`,
        retryAttempt: 2
      };
    case "currency-split-rounding":
      return {
        ...copy,
        fxSplitScenario: true,
        currency: "JPY_USD_SPLIT",
        legs: [
          { amountMinor: 97, rateNumerator: 100, rateDenominator: 97 },
          { amountMinor: 333, rateNumerator: 100, rateDenominator: 3 }
        ]
      };
    case "empty-collection":
      return { ...copy, items: [], tags: [], events: [] };
    case "proto-key-injection":
      return {
        ...copy,
        attributeKey: index % 2 === 0 ? "constructor" : "__proto__",
        roleKey: "prototype"
      };
    case "out-of-order-timestamp":
      return {
        ...copy,
        timestampMs: 1_700_000_000_000 - Math.floor(nextRand() * 86_400_000),
        outOfOrder: true
      };
    case "baseline-replay":
    default:
      return { ...copy, requestSeq: index };
  }
}

/**
 * Synthesizes a deterministic shadow-traffic corpus from seed fixtures.
 * Payload #714 (when count >= 715) is pinned to a multi-currency split refund rounding probe.
 */
export function generateShadowCorpus(
  seedFixtures: readonly Record<string, unknown>[],
  totalCount = 1000,
  seed = 0x5119_2026
): GeneratedShadowPayload[] {
  const safeFixtures = seedFixtures.length > 0 ? seedFixtures : [{ id: "seed-default", amountMinor: 1250 }];
  const rand = createSeededPrng(seed);
  const corpus: GeneratedShadowPayload[] = [];

  for (let i = 0; i < totalCount; i += 1) {
    const base = safeFixtures[i % safeFixtures.length] ?? { id: "seed-fallback" };
    const pinnedKind: MutationKind | undefined = i === 714 ? "currency-split-rounding" : undefined;
    const chosenKind =
      pinnedKind ?? MUTATION_KINDS[Math.floor(rand() * MUTATION_KINDS.length)] ?? "baseline-replay";
    corpus.push({
      index: i,
      mutationKind: chosenKind,
      payload: applyMutation(base, chosenKind, i, rand)
    });
  }

  return corpus;
}
