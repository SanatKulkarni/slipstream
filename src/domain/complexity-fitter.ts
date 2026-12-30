import type { ComplexityClass, ComplexityFitResult, ScalePoint } from "./types.ts";

interface CandidateModel {
  readonly complexity: ComplexityClass;
  readonly basis: (n: number) => number;
  readonly complexityPenalty: number;
}

const CANDIDATE_MODELS: readonly CandidateModel[] = [
  { complexity: "O(1)", basis: () => 1, complexityPenalty: 0.0 },
  { complexity: "O(log n)", basis: (n) => Math.log2(Math.max(2, n)), complexityPenalty: 0.008 },
  { complexity: "O(n)", basis: (n) => n, complexityPenalty: 0.015 },
  { complexity: "O(n log n)", basis: (n) => n * Math.log2(Math.max(2, n)), complexityPenalty: 0.024 },
  { complexity: "O(n^2)", basis: (n) => n * n, complexityPenalty: 0.035 },
  { complexity: "O(n^3)", basis: (n) => n * n * n, complexityPenalty: 0.048 }
];

const BOTTLENECK_CLASSES = new Set<ComplexityClass>(["O(n^2)", "O(n^3)"]);

function fitLinearModel(xs: readonly number[], ys: readonly number[]): { r2: number; slope: number } {
  const count = xs.length;
  if (count < 2) {
    return { r2: 1, slope: 0 };
  }
  const meanY = ys.reduce((acc, v) => acc + v, 0) / count;
  const totalVariance = ys.reduce((acc, v) => acc + (v - meanY) ** 2, 0);
  if (totalVariance <= 1e-12) {
    return { r2: 1, slope: 0 };
  }

  const meanX = xs.reduce((acc, v) => acc + v, 0) / count;
  const varianceX = xs.reduce((acc, v) => acc + (v - meanX) ** 2, 0);
  if (varianceX <= 1e-12) {
    return { r2: 0, slope: 0 };
  }

  let covariance = 0;
  for (let i = 0; i < count; i += 1) {
    covariance += ((xs[i] ?? 0) - meanX) * ((ys[i] ?? 0) - meanY);
  }
  const slope = Math.max(0, covariance / varianceX);
  const intercept = meanY - slope * meanX;

  let residualSum = 0;
  for (let i = 0; i < count; i += 1) {
    const predicted = intercept + slope * (xs[i] ?? 0);
    const actual = ys[i] ?? 0;
    residualSum += (actual - predicted) ** 2;
  }

  const r2 = Math.max(0, Math.min(1, 1 - residualSum / totalVariance));
  return { r2, slope };
}

/**
 * Classifies empirical scaling points into an asymptotic Big-O complexity class
 * using penalized least-squares regression across geometric input sizes.
 */
export function fitComplexityCurve(
  points: readonly ScalePoint[],
  hotspotHint = "Empirical V8 scaling harness"
): ComplexityFitResult {
  if (points.length === 0) {
    throw new Error("fitComplexityCurve requires at least one ScalePoint");
  }

  const sorted = [...points].sort((a, b) => a.inputSize - b.inputSize);
  const firstMedian = Math.max(0.001, sorted[0]?.medianMs ?? 0.001);
  const lastPoint = sorted.at(-1);
  const lastMedian = Math.max(0.001, lastPoint?.medianMs ?? firstMedian);
  const scalingRatio = Number((lastMedian / firstMedian).toFixed(2));
  const ys = sorted.map((p) => p.medianMs);

  // Near-flat latency across wide input ranges is O(1) regardless of minor jitter.
  if (scalingRatio < 1.65 && lastMedian < 2.5) {
    return {
      detectedClass: "O(1)",
      rSquared: 0.99,
      scalingRatioMaxToMin: scalingRatio,
      isBottleneck: false,
      points: sorted,
      hotspotSummary: `${hotspotHint} · flat O(1) curve (${lastMedian.toFixed(2)}ms at N=${lastPoint?.inputSize ?? 0})`
    };
  }

  let bestClass: ComplexityClass = "O(n)";
  let bestScore = -Infinity;
  let bestR2 = 0;

  for (const candidate of CANDIDATE_MODELS) {
    if (candidate.complexity === "O(1)") {
      continue;
    }
    const xs = sorted.map((p) => candidate.basis(p.inputSize));
    const { r2, slope } = fitLinearModel(xs, ys);
    if (slope <= 0) {
      continue;
    }
    const penalizedScore = r2 - candidate.complexityPenalty;
    if (penalizedScore > bestScore) {
      bestScore = penalizedScore;
      bestClass = candidate.complexity;
      bestR2 = Number(r2.toFixed(4));
    }
  }

  const maxHeapKb = Math.max(...sorted.map((p) => p.heapDeltaKb));
  const highTailOrHeap = lastMedian > 120 || maxHeapKb > 24_000;
  const isBottleneck = BOTTLENECK_CLASSES.has(bestClass) || highTailOrHeap;

  return {
    detectedClass: bestClass,
    rSquared: bestR2,
    scalingRatioMaxToMin: scalingRatio,
    isBottleneck,
    points: sorted,
    hotspotSummary: `${hotspotHint} · fitted ${bestClass} (R²=${bestR2.toFixed(3)}, ${scalingRatio}x growth, peak P99=${(lastPoint?.p99Ms ?? 0).toFixed(1)}ms)`
  };
}
