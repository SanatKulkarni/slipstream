import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitComplexityCurve } from "../../src/domain/complexity-fitter.ts";
import { estimateCloudCostImpact } from "../../src/domain/cost-estimator.ts";
import {
  canonicalizeValue,
  evaluateDifferentialShadowPairs,
  scrubPayloadPii
} from "../../src/domain/differential-oracle.ts";
import { createSeededPrng, generateShadowCorpus } from "../../src/domain/mutation-generator.ts";
import { evaluateLocalSonarRules } from "../../src/domain/sonar-static-rules.ts";
import type { ScalePoint } from "../../src/domain/types.ts";

describe("Domain Layer — Big-O Complexity Fitter & Cost Estimator", () => {
  it("classifies quadratic O(n^2) scaling curves accurately and flags bottleneck", () => {
    const quadraticPoints: ScalePoint[] = [10, 50, 250, 1000, 2500].map((n) => ({
      inputSize: n,
      medianMs: 0.0005 * n * n + 0.2,
      p95Ms: 0.00055 * n * n + 0.25,
      p99Ms: 0.0006 * n * n + 0.3,
      heapDeltaKb: n * 2
    }));

    const fit = fitComplexityCurve(quadraticPoints, "reconcileOrders");
    assert.equal(fit.detectedClass, "O(n^2)");
    assert.equal(fit.isBottleneck, true);
    assert.ok(fit.rSquared > 0.98);
  });

  it("classifies linear O(n) and constant O(1) scaling curves without false positives", () => {
    const linearPoints: ScalePoint[] = [10, 50, 250, 1000, 2500].map((n) => ({
      inputSize: n,
      medianMs: 0.01 * n + 0.1,
      p95Ms: 0.011 * n + 0.1,
      p99Ms: 0.012 * n + 0.12,
      heapDeltaKb: Math.round(n * 0.4)
    }));
    const linearFit = fitComplexityCurve(linearPoints, "indexedLookup");
    assert.equal(linearFit.detectedClass, "O(n)");
    assert.equal(linearFit.isBottleneck, false);

    const constantPoints: ScalePoint[] = [10, 100, 1000, 5000].map((n) => ({
      inputSize: n,
      medianMs: 0.35,
      p95Ms: 0.4,
      p99Ms: 0.45,
      heapDeltaKb: 12
    }));
    const constFit = fitComplexityCurve(constantPoints, "hashLookup");
    assert.equal(constFit.detectedClass, "O(1)");
    assert.equal(constFit.isBottleneck, false);
  });

  it("estimates monthly vCPU hours and USD savings from P99 reduction", () => {
    const base = fitComplexityCurve([
      { inputSize: 100, medianMs: 12, p95Ms: 15, p99Ms: 18, heapDeltaKb: 1024 },
      { inputSize: 5000, medianMs: 3200, p95Ms: 3500, p99Ms: 3840, heapDeltaKb: 64_000 }
    ]);
    const cand = fitComplexityCurve([
      { inputSize: 100, medianMs: 0.4, p95Ms: 0.5, p99Ms: 0.6, heapDeltaKb: 256 },
      { inputSize: 5000, medianMs: 12, p95Ms: 14, p99Ms: 16, heapDeltaKb: 4096 }
    ]);

    const impact = estimateCloudCostImpact(base, cand, 50_000);
    assert.equal(impact.speedupFactor, 240);
    assert.ok(impact.latencyReductionPct > 99);
    assert.ok(impact.estimatedMonthlyCpuHoursSaved > 1500);
    assert.ok(impact.estimatedMonthlyUsdSaved > 70);
  });
});

describe("Domain Layer — Deterministic Shadow Mutator & Differential Oracle", () => {
  it("generates reproducible 1,000-payload corpora and pins payload #714 to currency rounding", () => {
    const prngA = createSeededPrng(42);
    const prngB = createSeededPrng(42);
    assert.equal(prngA(), prngB());

    const corpusA = generateShadowCorpus([{ orderId: "ord-1", amountMinor: 500 }], 1000);
    const corpusB = generateShadowCorpus([{ orderId: "ord-1", amountMinor: 500 }], 1000);
    assert.equal(corpusA.length, 1000);
    assert.equal(corpusA[714]?.mutationKind, "currency-split-rounding");
    assert.equal(canonicalizeValue(corpusA[250]), canonicalizeValue(corpusB[250]));
  });

  it("detects 0.01 rounding mismatches, separates baseline crashes, and scrubs PII", () => {
    const scrubbed = scrubPayloadPii({ email: "alice@example.com", nested: { token: "sec-1", ok: 1 } });
    assert.deepEqual(scrubbed, { email: "[REDACTED]", nested: { token: "[REDACTED]", ok: 1 } });

    const report = evaluateDifferentialShadowPairs([
      {
        index: 0,
        mutationKind: "baseline-replay",
        payload: { a: 1, b: 2 },
        baseline: { ok: true, value: { total: 100, items: ["x"] } },
        candidate: { ok: true, value: { items: ["x"], total: 100 } }
      },
      {
        index: 1,
        mutationKind: "nullable-optional",
        payload: { discountCode: null },
        baseline: { ok: false, errorMessage: "Cannot read properties of null" },
        candidate: { ok: true, value: { total: 100 } }
      },
      {
        index: 714,
        mutationKind: "currency-split-rounding",
        payload: { currency: "JPY_USD_SPLIT" },
        baseline: { ok: true, value: { settledCents: 1000 } },
        candidate: { ok: true, value: { settledCents: 999 } }
      }
    ]);

    assert.equal(report.passedParity, false);
    assert.equal(report.mismatches.length, 1);
    assert.equal(report.mismatches[0]?.payloadIndex, 714);
    assert.equal(report.edgeCrashesFound.length, 1);
    assert.equal(report.edgeCrashesFound[0]?.fixedInCandidate, true);
  });
});

describe("Domain Layer — Local SonarQube Rule Gate", () => {
  it("flags S3776 Cognitive Complexity > 15 and passes refactored helpers", () => {
    const messySource = `
export function messyAnalytics(items: number[]) {
  let acc = 0;
  for (const x of items) {
    if (x > 0 && x < 100 || x === 999) {
      for (const y of items) {
        if (y > 10 && y !== x) {
          if (x + y > 50) {
            acc += 1;
          } else {
            acc -= 1;
          }
        }
      }
    }
  }
  return acc;
}
`;
    const failed = evaluateLocalSonarRules([{ filePath: "analytics.ts", content: messySource }]);
    assert.equal(failed.qualityGateStatus, "FAILED");
    assert.equal(failed.cognitiveComplexityViolations, 1);
    assert.equal(failed.issues[0]?.rule, "typescript:S3776");

    const cleanSource = `
export function cleanAnalytics(items: readonly number[]): number {
  return items.reduce((sum, value) => sum + (value > 0 ? value : 0), 0);
}
`;
    const passed = evaluateLocalSonarRules([{ filePath: "analytics.ts", content: cleanSource }]);
    assert.equal(passed.qualityGateStatus, "PASSED");
    assert.equal(passed.issues.length, 0);
  });
});
