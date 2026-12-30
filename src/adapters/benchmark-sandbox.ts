import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { fitComplexityCurve } from "../domain/complexity-fitter.ts";
import {
  evaluateDifferentialShadowPairs,
  type ShadowComparisonPair,
  type SingleShadowExecutionOutcome
} from "../domain/differential-oracle.ts";
import { generateShadowCorpus } from "../domain/mutation-generator.ts";
import type { ComplexityFitResult, ShadowReplayReport, ScalePoint } from "../domain/types.ts";

interface LoadedTargetModule {
  readonly fn: (input: unknown) => unknown;
  readonly buildScaleWorkload?: (size: number) => unknown;
}

let importCounter = 0;

async function loadTargetModule(
  moduleFilePath: string,
  exportName: string
): Promise<LoadedTargetModule> {
  importCounter += 1;
  const url = `${pathToFileURL(moduleFilePath).href}?bust=${Date.now()}_${importCounter}`;
  const mod = (await import(url)) as Record<string, unknown>;
  const fn = mod[exportName];
  if (typeof fn !== "function") {
    throw new Error(`Export '${exportName}' is not a function in ${moduleFilePath}`);
  }
  const builder = mod.buildScaleWorkload;
  return {
    fn: fn as (input: unknown) => unknown,
    ...(typeof builder === "function"
      ? { buildScaleWorkload: builder as (size: number) => unknown }
      : {})
  };
}

function percentile(sortedValues: readonly number[], pct: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sortedValues.length) - 1)
  );
  return sortedValues[idx] ?? 0;
}

function executeSafely(fn: (input: unknown) => unknown, payload: unknown): SingleShadowExecutionOutcome {
  try {
    const value = fn(structuredClone(payload));
    return { ok: true, value };
  } catch (error) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { ok: false, errorMessage: message };
  }
}

/**
 * Runs empirical Wind-Tunnel scaling benchmarks across geometric input sizes (`N`)
 * and computes median, P95, P99 latency, heap delta, and fitted Big-O complexity class.
 */
export async function runEmpiricalWindTunnel(options: {
  readonly moduleFilePath: string;
  readonly exportName: string;
  readonly sizes?: readonly number[];
  readonly iterationsPerSize?: number;
  readonly label?: string;
}): Promise<ComplexityFitResult> {
  const sizes = options.sizes ?? [30, 120, 450, 1200, 2400];
  const iterations = options.iterationsPerSize ?? 5;
  const loaded = await loadTargetModule(options.moduleFilePath, options.exportName);

  const buildWorkload =
    loaded.buildScaleWorkload ??
    ((size: number) => ({
      items: Array.from({ length: size }, (_, i) => ({ id: i, value: `item-${i}` }))
    }));

  // Warmup V8 JIT before recording timing points
  const warmupInput = buildWorkload(sizes[0] ?? 20);
  for (let w = 0; w < 3; w += 1) {
    executeSafely(loaded.fn, warmupInput);
  }

  const points: ScalePoint[] = [];
  for (const size of sizes) {
    const workload = buildWorkload(size);
    const timings: number[] = [];
    const heapBefore = process.memoryUsage().heapUsed;

    for (let iter = 0; iter < iterations; iter += 1) {
      const start = performance.now();
      loaded.fn(workload);
      const elapsed = performance.now() - start;
      timings.push(elapsed);
    }

    const heapAfter = process.memoryUsage().heapUsed;
    const sorted = [...timings].sort((a, b) => a - b);

    points.push({
      inputSize: size,
      medianMs: Number(percentile(sorted, 50).toFixed(3)),
      p95Ms: Number(percentile(sorted, 95).toFixed(3)),
      p99Ms: Number(percentile(sorted, 99).toFixed(3)),
      heapDeltaKb: Math.max(0, Math.round((heapAfter - heapBefore) / 1024))
    });
  }

  return fitComplexityCurve(points, options.label ?? options.exportName);
}

interface PersistedShadowCursor {
  readonly completedCount: number;
  readonly pairs: ShadowComparisonPair[];
}

/**
 * Replays `totalPayloads` (default 1,000) mutated shadow requests side-by-side against
 * `main` and `candidate`, flushing atomic batch cursors every `batchSize` payloads so a
 * crash mid-replay resumes from the last completed batch without repeating finished batches.
 */
export async function runDifferentialShadowReplay(options: {
  readonly baselineFilePath: string;
  readonly candidateFilePath: string;
  readonly exportName: string;
  readonly seedFixtures: readonly Record<string, unknown>[];
  readonly totalPayloads?: number;
  readonly batchSize?: number;
  readonly cursorFilePath: string;
  readonly batchDelayMs?: number;
  readonly onBatchProgress?: (completed: number, total: number) => Promise<void> | void;
}): Promise<{ report: ShadowReplayReport; resumedFromBatchCursor: number }> {
  const total = options.totalPayloads ?? 1000;
  const batchSize = options.batchSize ?? 200;
  const corpus = generateShadowCorpus(options.seedFixtures, total);

  const baselineMod = await loadTargetModule(options.baselineFilePath, options.exportName);
  const candidateMod = await loadTargetModule(options.candidateFilePath, options.exportName);

  let pairs: ShadowComparisonPair[] = [];
  let startOffset = 0;

  if (existsSync(options.cursorFilePath)) {
    try {
      const saved = JSON.parse(readFileSync(options.cursorFilePath, "utf8")) as PersistedShadowCursor;
      if (saved.completedCount > 0 && saved.completedCount < total) {
        pairs = saved.pairs;
        startOffset = saved.completedCount;
      }
    } catch {
      pairs = [];
      startOffset = 0;
    }
  }

  const resumedFromBatchCursor = startOffset;
  mkdirSync(dirname(options.cursorFilePath), { recursive: true });

  for (let offset = startOffset; offset < total; offset += batchSize) {
    const end = Math.min(total, offset + batchSize);
    for (let idx = offset; idx < end; idx += 1) {
      const item = corpus[idx];
      if (!item) {
        continue;
      }
      const baseOut = executeSafely(baselineMod.fn, item.payload);
      const candOut = executeSafely(candidateMod.fn, item.payload);
      pairs.push({
        index: item.index,
        mutationKind: item.mutationKind,
        payload: item.payload,
        baseline: baseOut,
        candidate: candOut
      });
    }

    const cursorData: PersistedShadowCursor = {
      completedCount: end,
      pairs
    };
    const tmpPath = `${options.cursorFilePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(cursorData), "utf8");
    renameSync(tmpPath, options.cursorFilePath);

    await options.onBatchProgress?.(end, total);
    if (options.batchDelayMs && options.batchDelayMs > 0) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, options.batchDelayMs));
    }
  }

  // Clean cursor file once all batches finish so a subsequent repair loop starts fresh
  if (existsSync(options.cursorFilePath)) {
    rmSync(options.cursorFilePath, { force: true });
  }

  return {
    report: evaluateDifferentialShadowPairs(pairs, total),
    resumedFromBatchCursor
  };
}

export function saveFailingReproArtifact(
  runsDir: string,
  targetId: string,
  report: ShadowReplayReport
): string | undefined {
  const firstMismatch = report.mismatches[0];
  if (!firstMismatch) {
    return undefined;
  }
  const reproDir = join(runsDir, "repros");
  mkdirSync(reproDir, { recursive: true });
  const filePath = join(reproDir, `${targetId}-payload-${firstMismatch.payloadIndex}.json`);
  writeFileSync(
    filePath,
    `${JSON.stringify(
      {
        targetId,
        capturedAt: new Date().toISOString(),
        mismatch: firstMismatch
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  return filePath;
}
