export interface UserActivityEvent {
  readonly userId: string;
  readonly cohortMonth: string;
  readonly dayOffset: number;
  readonly revenueCents: number;
}

export interface CohortInput {
  readonly events?: readonly UserActivityEvent[] | null;
  readonly targetDayWindow?: number;
}

export interface CohortBucketSummary {
  readonly cohortMonth: string;
  readonly activeUsers: number;
  readonly retainedUsers: number;
  readonly retentionPct: number;
  readonly cohortRevenueCents: number;
}

interface MutableCohortAccumulator {
  readonly active: Set<string>;
  readonly retained: Set<string>;
  revenueCents: number;
}

function getOrCreateBucket(
  buckets: Map<string, MutableCohortAccumulator>,
  month: string
): MutableCohortAccumulator {
  const existing = buckets.get(month);
  if (existing) {
    return existing;
  }
  const created: MutableCohortAccumulator = {
    active: new Set<string>(),
    retained: new Set<string>(),
    revenueCents: 0
  };
  buckets.set(month, created);
  return created;
}

function recordCohortEvent(
  buckets: Map<string, MutableCohortAccumulator>,
  ev: UserActivityEvent,
  windowDays: number
): void {
  const bucket = getOrCreateBucket(buckets, ev.cohortMonth);
  bucket.revenueCents += ev.revenueCents;
  bucket.active.add(ev.userId);
  if (ev.dayOffset >= windowDays) {
    bucket.retained.add(ev.userId);
  }
}

function toCohortSummary(month: string, acc: MutableCohortAccumulator): CohortBucketSummary {
  const activeUsers = acc.active.size;
  const retainedUsers = acc.retained.size;
  const retentionPct =
    activeUsers === 0 ? 0 : Number(((retainedUsers / activeUsers) * 100).toFixed(2));
  return {
    cohortMonth: month,
    activeUsers,
    retainedUsers,
    retentionPct,
    cohortRevenueCents: acc.revenueCents
  };
}

export function computeCohortRetention(input: CohortInput): CohortBucketSummary[] {
  const events = Array.isArray(input.events) ? input.events : [];
  const windowDays = input.targetDayWindow ?? 7;
  const buckets = new Map<string, MutableCohortAccumulator>();

  for (const ev of events) {
    recordCohortEvent(buckets, ev, windowDays);
  }

  return [...buckets.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((month) => toCohortSummary(month, getOrCreateBucket(buckets, month)));
}

export function buildScaleWorkload(size: number): CohortInput {
  const months = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
  const events: UserActivityEvent[] = Array.from({ length: size }, (_, idx) => ({
    userId: `USR-${idx % Math.max(10, Math.floor(size * 0.75))}`,
    cohortMonth: months[idx % months.length] ?? "2026-12",
    dayOffset: idx % 21,
    revenueCents: (idx % 15) * 250
  }));
  return { events, targetDayWindow: 7 };
}
