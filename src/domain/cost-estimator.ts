import type { ComplexityFitResult, CostImpactEstimate } from "./types.ts";

// Blended cloud vCPU-hour + memory rate (AWS Fargate / Cloud Run equivalent).
const USD_PER_VCPU_HOUR = 0.0485;
const DAYS_PER_MONTH = 30;
const MS_PER_HOUR = 3_600_000;

/**
 * Translates before/after Wind-Tunnel P99 latency and heap measurements into
 * concrete monthly vCPU hours and estimated cloud compute savings.
 */
export function estimateCloudCostImpact(
  baseline: ComplexityFitResult,
  candidate: ComplexityFitResult,
  dailyRequests: number
): CostImpactEstimate {
  const basePeak = baseline.points.at(-1);
  const candPeak = candidate.points.at(-1);

  const baselineP99Ms = Math.max(0.05, basePeak?.p99Ms ?? 1);
  const candidateP99Ms = Math.max(0.05, candPeak?.p99Ms ?? baselineP99Ms);
  const baselineHeap = Math.max(1, basePeak?.heapDeltaKb ?? 1);
  const candidateHeap = Math.max(0, candPeak?.heapDeltaKb ?? baselineHeap);

  const speedupFactor = Number((baselineP99Ms / candidateP99Ms).toFixed(2));
  const latencyReductionPct = Number(
    Math.max(0, ((baselineP99Ms - candidateP99Ms) / baselineP99Ms) * 100).toFixed(1)
  );
  const heapReductionPct = Number(
    Math.max(0, ((baselineHeap - candidateHeap) / baselineHeap) * 100).toFixed(1)
  );

  const monthlyRequests = Math.max(0, dailyRequests) * DAYS_PER_MONTH;
  const msSavedPerRequest = Math.max(0, baselineP99Ms - candidateP99Ms);
  const cpuHoursSaved = (monthlyRequests * msSavedPerRequest) / MS_PER_HOUR;
  const memoryMultiplier = 1 + Math.min(0.6, Math.max(0, baselineHeap - candidateHeap) / 65_536);
  const monthlyUsdSaved = cpuHoursSaved * USD_PER_VCPU_HOUR * memoryMultiplier;

  return {
    baselineP99Ms: Number(baselineP99Ms.toFixed(2)),
    candidateP99Ms: Number(candidateP99Ms.toFixed(2)),
    speedupFactor,
    latencyReductionPct,
    heapReductionPct,
    estimatedMonthlyCpuHoursSaved: Number(cpuHoursSaved.toFixed(1)),
    estimatedMonthlyUsdSaved: Number(monthlyUsdSaved.toFixed(2))
  };
}
