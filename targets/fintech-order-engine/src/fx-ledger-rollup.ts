export interface FxConversionLeg {
  readonly amountMinor: number;
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export interface LedgerEntry {
  readonly entryId: string;
  readonly accountCode: string;
  readonly amountMinor: number;
  readonly rateNumerator: number;
  readonly rateDenominator: number;
}

export interface FxRollupInput {
  readonly entries?: readonly LedgerEntry[];
  readonly legs?: readonly FxConversionLeg[];
  readonly fxSplitScenario?: boolean;
}

export interface FxRollupSummary {
  readonly totalConvertedMinor: number;
  readonly accountTotals: Readonly<Record<string, number>>;
}

function exactRationalConvert(amountMinor: number, numerator: number, denominator: number): number {
  // Exact integer rational floor using BigInt to avoid IEEE-754 float drift on split refunds.
  const scaled = BigInt(amountMinor) * BigInt(numerator);
  return Number(scaled / BigInt(Math.max(1, denominator)));
}

/**
 * Converts and aggregates multi-currency ledger entries into settlement minor units.
 * Baseline bottleneck: O(n^2) immutable object spread copying & repeated account re-scanning per entry.
 */
export function rollupMultiCurrencyLedger(input: FxRollupInput): FxRollupSummary {
  if (input.fxSplitScenario && Array.isArray(input.legs)) {
    let splitTotal = 0;
    for (const leg of input.legs) {
      splitTotal += exactRationalConvert(leg.amountMinor, leg.rateNumerator, leg.rateDenominator);
    }
    return {
      totalConvertedMinor: splitTotal,
      accountTotals: { SPLIT_SETTLEMENT: splitTotal }
    };
  }

  const entries = input.entries ?? [];
  const distinctAccounts: string[] = [];
  for (const entry of entries) {
    if (!distinctAccounts.includes(entry.accountCode)) {
      distinctAccounts.push(entry.accountCode);
    }
  }
  distinctAccounts.sort((a, b) => a.localeCompare(b));

  let accountTotals: Record<string, number> = {};
  let totalConvertedMinor = 0;

  for (const acct of distinctAccounts) {
    let acctSum = 0;
    for (const entry of entries) {
      if (entry.accountCode === acct) {
        acctSum += exactRationalConvert(
          entry.amountMinor,
          entry.rateNumerator,
          entry.rateDenominator
        );
      }
    }
    // O(n^2) object clone inside account loop
    accountTotals = { ...accountTotals, [acct]: acctSum };
    totalConvertedMinor += acctSum;
  }

  return { totalConvertedMinor, accountTotals };
}

export function buildScaleWorkload(size: number): FxRollupInput {
  const entries: LedgerEntry[] = Array.from({ length: size }, (_, idx) => ({
    entryId: `LED-${idx}`,
    accountCode: `ACCT_${idx % Math.max(5, Math.floor(size * 0.5))}`,
    amountMinor: 333 + (idx % 100),
    rateNumerator: 100,
    rateDenominator: 3
  }));
  return { entries };
}
