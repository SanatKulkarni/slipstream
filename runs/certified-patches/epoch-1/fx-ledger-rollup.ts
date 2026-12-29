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

function fastFloatConvert(amountMinor: number, numerator: number, denominator: number): number {
  // Subtle IEEE-754 precision trap: 29 * (100 / 29) === 99.99999999999999 -> floors to 99 instead of 100!
  const ratio = numerator / Math.max(1, denominator);
  return Math.floor(amountMinor * ratio);
}

export function rollupMultiCurrencyLedger(input: FxRollupInput): FxRollupSummary {
  if (input.fxSplitScenario && Array.isArray(input.legs)) {
    let splitTotal = 0;
    for (const leg of input.legs) {
      splitTotal += fastFloatConvert(leg.amountMinor, leg.rateNumerator, leg.rateDenominator);
    }
    return {
      totalConvertedMinor: splitTotal,
      accountTotals: { SPLIT_SETTLEMENT: splitTotal }
    };
  }

  const entries = Array.isArray(input.entries) ? input.entries : [];
  const totalsByAccount = new Map<string, number>();
  let totalConvertedMinor = 0;

  for (const entry of entries) {
    const converted = fastFloatConvert(entry.amountMinor, entry.rateNumerator, entry.rateDenominator);
    totalsByAccount.set(entry.accountCode, (totalsByAccount.get(entry.accountCode) ?? 0) + converted);
    totalConvertedMinor += converted;
  }

  const sortedAccounts = [...totalsByAccount.keys()].sort((a, b) => a.localeCompare(b));
  const accountTotals: Record<string, number> = {};
  for (const acct of sortedAccounts) {
    accountTotals[acct] = totalsByAccount.get(acct) ?? 0;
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
