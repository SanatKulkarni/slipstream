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

/**
 * Computes D7/D30 cohort retention and revenue rollups from user activity logs.
 * Baseline bottleneck: O(n^2) repeated full-array scans per event to deduplicate users and cohorts.
 */
export function computeCohortRetention(input: CohortInput): CohortBucketSummary[] {
  const events = Array.isArray(input.events) ? input.events : [];
  const windowDays = input.targetDayWindow ?? 7;

  const cohortMonths: string[] = [];
  for (const ev of events) {
    if (!cohortMonths.includes(ev.cohortMonth)) {
      cohortMonths.push(ev.cohortMonth);
    }
  }
  cohortMonths.sort((a, b) => a.localeCompare(b));

  const summaries: CohortBucketSummary[] = [];
  for (const month of cohortMonths) {
    const activeUserIds: string[] = [];
    const retainedUserIds: string[] = [];
    let cohortRevenueCents = 0;

    for (const ev of events) {
      if (ev.cohortMonth !== month) {
        continue;
      }
      cohortRevenueCents += ev.revenueCents;
      if (!activeUserIds.includes(ev.userId)) {
        activeUserIds.push(ev.userId);
      }
      if (ev.dayOffset >= windowDays && !retainedUserIds.includes(ev.userId)) {
        retainedUserIds.push(ev.userId);
      }
    }

    const retentionPct =
      activeUserIds.length === 0
        ? 0
        : Number(((retainedUserIds.length / activeUserIds.length) * 100).toFixed(2));

    summaries.push({
      cohortMonth: month,
      activeUsers: activeUserIds.length,
      retainedUsers: retainedUserIds.length,
      retentionPct,
      cohortRevenueCents
    });
  }

  return summaries;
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
