export type ComplexityClass = "O(1)" | "O(log n)" | "O(n)" | "O(n log n)" | "O(n^2)" | "O(n^3)";

export interface ScalePoint {
  readonly inputSize: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly heapDeltaKb: number;
}

export interface ComplexityFitResult {
  readonly detectedClass: ComplexityClass;
  readonly rSquared: number;
  readonly scalingRatioMaxToMin: number;
  readonly isBottleneck: boolean;
  readonly points: readonly ScalePoint[];
  readonly hotspotSummary: string;
}

export interface CostImpactEstimate {
  readonly baselineP99Ms: number;
  readonly candidateP99Ms: number;
  readonly speedupFactor: number;
  readonly latencyReductionPct: number;
  readonly heapReductionPct: number;
  readonly estimatedMonthlyCpuHoursSaved: number;
  readonly estimatedMonthlyUsdSaved: number;
}

export interface ShadowMismatch {
  readonly payloadIndex: number;
  readonly mutationKind: string;
  readonly reason: string;
  readonly baselineSample: string;
  readonly candidateSample: string;
  readonly payloadPreview: string;
}

export interface EdgeCrashFinding {
  readonly payloadIndex: number;
  readonly mutationKind: string;
  readonly errorMessage: string;
  readonly fixedInCandidate: boolean;
  readonly payloadPreview: string;
}

export interface ShadowReplayReport {
  readonly totalPayloads: number;
  readonly completedPayloads: number;
  readonly parityMatches: number;
  readonly parityPct: number;
  readonly mismatches: readonly ShadowMismatch[];
  readonly edgeCrashesFound: readonly EdgeCrashFinding[];
  readonly passedParity: boolean;
}

export interface SonarIssueSummary {
  readonly key: string;
  readonly rule: string;
  readonly severity: string;
  readonly message: string;
  readonly line?: number;
  readonly component: string;
}

export interface SonarCertificationReport {
  readonly qualityGateStatus: "PASSED" | "FAILED";
  readonly cognitiveComplexityViolations: number;
  readonly securityHotspots: number;
  readonly codeSmells: number;
  readonly bugs: number;
  readonly issues: readonly SonarIssueSummary[];
  readonly source: "sonarcloud-api" | "local-static-gate";
}

export interface TirionUsageMetrics {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedSavedTokens: number;
  readonly costUsd: number;
  readonly durationMs: number;
}

export interface TirionInvocationReceipt {
  readonly sessionId: string;
  readonly resumedFromSessionId?: string;
  readonly outcome: "succeeded" | "failed" | "timed_out" | "cancelled";
  readonly summaryText: string;
  readonly modifiedFiles: readonly string[];
  readonly usage: TirionUsageMetrics;
  readonly mode: "tirion-cli" | "supervised-worker";
}

export type TargetStepPhase =
  | "S1_DISCOVERED"
  | "S2_PROFILED"
  | "S3_PATCHED"
  | "S4_SHADOW_VERIFIED"
  | "S5_SONAR_CERTIFIED"
  | "S6_CERTIFIED_PR"
  | "S6_ROLLED_BACK"
  | "S6_CLEAN_NOOP";

export interface TargetModuleDescriptor {
  readonly id: string;
  readonly name: string;
  readonly relativeFilePath: string;
  readonly exportName: string;
  readonly routePath: string;
  readonly dailyRequestsEstimate: number;
  readonly description: string;
}

export interface TargetShiftRecord {
  readonly target: TargetModuleDescriptor;
  readonly epoch: number;
  phase: TargetStepPhase;
  stepNumber: number;
  readonly totalSteps: number;
  baselineProfile?: ComplexityFitResult;
  candidateProfile?: ComplexityFitResult;
  costImpact?: CostImpactEstimate;
  tirionReceipts: TirionInvocationReceipt[];
  shadowReport?: ShadowReplayReport;
  sonarHistory: SonarCertificationReport[];
  branchName?: string;
  commitSha?: string;
  rollbackReason?: string;
  quarantineMemoryId?: string;
  updatedAt: string;
}

export interface ShiftTelemetrySnapshot {
  readonly shiftId: string;
  readonly pid: number;
  readonly startedAt: string;
  readonly lastHeartbeatAt: string;
  readonly epoch: number;
  readonly status: "running" | "paused" | "completed" | "recovering";
  readonly activeAgentRole: "cartographer" | "wind-tunnel-profiler" | "pit-crew-lead" | "shadow-twin" | "sonar-certifier" | "idle";
  readonly currentTargetId?: string;
  readonly currentStepLabel: string;
  readonly shadowCursor?: { readonly completed: number; readonly total: number };
  readonly recoveredFromCrash: boolean;
  readonly lastRecoveryMessage?: string;
  readonly targets: readonly TargetShiftRecord[];
  readonly totals: {
    readonly certifiedCount: number;
    readonly rolledBackCount: number;
    readonly edgeCrashesHardened: number;
    readonly sonarRepairsSucceeded: number;
    readonly cumulativeMonthlyUsdSaved: number;
    readonly totalTirionTokensSaved: number;
  };
}
