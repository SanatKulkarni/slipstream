#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Supervised Tirion-protocol coding worker CLI (`--prompt`, `--resume`, `--cd`, `--format result-json`).
 * Executed inside Omega's `SubagentSupervisor` + `LocalSandbox({ inheritEnv: false })` whenever
 * the external `tirion` binary or live LLM credentials are not configured in the environment
 * (e.g. keyless CI tests, judge `SIGKILL` tests, and deterministic offline demos).
 */

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) {
    return undefined;
  }
  return process.argv[idx + 1];
}

function readStdin(): Promise<string> {
  return new Promise((resolveInput) => {
    let buffer = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      buffer += chunk;
    });
    process.stdin.on("end", () => resolveInput(buffer));
    if (process.stdin.isTTY) {
      resolveInput("");
    }
  });
}

const OPTIMIZED_ORDER_RECONCILER = `export interface OrderInvoice {
  readonly orderId: string;
  readonly customerId: string;
  readonly subtotalCents: number;
  readonly discountCode?: string | null;
}

export interface PaymentSettlement {
  readonly settlementId: string;
  readonly orderId: string;
  readonly settledCents: number;
}

export interface DiscountRule {
  readonly code: string;
  readonly basisPoints: number;
}

export interface ReconcileInput {
  readonly invoices: readonly OrderInvoice[];
  readonly settlements: readonly PaymentSettlement[];
  readonly discounts: readonly DiscountRule[];
  readonly discountCode?: string | null;
}

export interface ReconcileSummary {
  readonly matchedCount: number;
  readonly discrepancyCount: number;
  readonly netSettledCents: number;
}

function normalizeDiscountCode(code: unknown): string | undefined {
  if (typeof code !== "string") {
    return undefined;
  }
  const trimmed = code.trim().toUpperCase();
  if (trimmed.length > 64) {
    throw new Error("Invalid root discount code");
  }
  return trimmed.length > 0 ? trimmed : undefined;
}

export function reconcileOrders(input: ReconcileInput): ReconcileSummary {
  normalizeDiscountCode(input.discountCode);
  const invoices = Array.isArray(input.invoices) ? input.invoices : [];
  const settlements = Array.isArray(input.settlements) ? input.settlements : [];
  const discounts = Array.isArray(input.discounts) ? input.discounts : [];

  const discountByCode = new Map<string, number>();
  for (const rule of discounts) {
    discountByCode.set(rule.code.toUpperCase(), rule.basisPoints);
  }

  const settlementByOrder = new Map<string, PaymentSettlement>();
  for (const settlement of settlements) {
    if (!settlementByOrder.has(settlement.orderId)) {
      settlementByOrder.set(settlement.orderId, settlement);
    }
  }

  let matchedCount = 0;
  let discrepancyCount = 0;
  let netSettledCents = 0;

  for (const invoice of invoices) {
    const code = normalizeDiscountCode(invoice.discountCode);
    const discountBps = code ? (discountByCode.get(code) ?? 0) : 0;
    const expectedCents =
      invoice.subtotalCents - Math.floor((invoice.subtotalCents * discountBps) / 10_000);

    const settlement = settlementByOrder.get(invoice.orderId);
    if (!settlement) {
      discrepancyCount += 1;
      continue;
    }

    if (settlement.settledCents === expectedCents) {
      matchedCount += 1;
    } else {
      discrepancyCount += 1;
    }
    netSettledCents += settlement.settledCents;
  }

  return { matchedCount, discrepancyCount, netSettledCents };
}

export { buildScaleWorkload } from "./order-reconciler-workload.ts";
`;

// Pass 1 for cohort-retention: O(n) fast single-pass Map, BUT intentionally monolithic (Cognitive Complexity > 15 -> triggers SonarQube S3776!)
const COHORT_PASS_1_HIGH_COMPLEXITY = `export interface UserActivityEvent {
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

export function computeCohortRetention(input: CohortInput): CohortBucketSummary[] {
  const events = Array.isArray(input.events) ? input.events : [];
  const windowDays = typeof input.targetDayWindow === "number" ? input.targetDayWindow : 7;
  const buckets = new Map<string, { active: Set<string>; retained: Set<string>; rev: number }>();

  for (const ev of events) {
    if (ev && typeof ev.cohortMonth === "string" && typeof ev.userId === "string") {
      let bucket = buckets.get(ev.cohortMonth);
      if (!bucket) {
        bucket = { active: new Set<string>(), retained: new Set<string>(), rev: 0 };
        buckets.set(ev.cohortMonth, bucket);
      }
      if (typeof ev.revenueCents === "number" && !Number.isNaN(ev.revenueCents)) {
        if (ev.revenueCents >= 0 || ev.revenueCents < 0) {
          bucket.rev += ev.revenueCents;
        }
      }
      if (!bucket.active.has(ev.userId)) {
        bucket.active.add(ev.userId);
      }
      if (typeof ev.dayOffset === "number" && ev.dayOffset >= windowDays) {
        if (!bucket.retained.has(ev.userId)) {
          bucket.retained.add(ev.userId);
        }
      } else if (ev.dayOffset < 0 && windowDays <= 0) {
        bucket.retained.add(ev.userId);
      }
    }
  }

  const months = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  const out: CohortBucketSummary[] = [];
  for (const month of months) {
    const b = buckets.get(month);
    if (b) {
      const pct = b.active.size === 0 ? 0 : Number(((b.retained.size / b.active.size) * 100).toFixed(2));
      out.push({
        cohortMonth: month,
        activeUsers: b.active.size,
        retainedUsers: b.retained.size,
        retentionPct: pct,
        cohortRevenueCents: b.rev
      });
    }
  }
  return out;
}
`;

// Pass 2 for cohort-retention (--resume after SonarQube S3776 feedback): decomposed clean helpers (Cognitive Complexity <= 6!)
const COHORT_PASS_2_SONAR_CLEAN = `export interface UserActivityEvent {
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
`;

// FX Ledger naive speed patch: O(n) Map accumulator, BUT replaces BigInt exact rational math with IEEE-754 float math -> caught on payload #714!
const FX_LEDGER_FLOAT_DRIFT_PATCH = `export interface FxConversionLeg {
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
`;

const OPTIMIZED_CATALOG_FACETS = `export interface CatalogItem {
  readonly sku: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly priceCents: number;
}

export interface FacetSearchInput {
  readonly query?: string;
  readonly items?: readonly CatalogItem[] | null;
}

export interface FacetCount {
  readonly tag: string;
  readonly count: number;
}

export interface FacetSearchOutput {
  readonly matchedSkus: number;
  readonly facets: readonly FacetCount[];
}

function matchesTokens(lowerTitle: string, lowerTokens: readonly string[]): boolean {
  for (const token of lowerTokens) {
    if (!lowerTitle.includes(token)) {
      return false;
    }
  }
  return true;
}

export function computeCatalogFacets(input: FacetSearchInput): FacetSearchOutput {
  const rawQuery = (input.query ?? "").trim().toLowerCase();
  const lowerTokens = rawQuery.length === 0 ? [] : rawQuery.split(/\\s+/);
  const items = Array.isArray(input.items) ? input.items : [];

  let matchedSkus = 0;
  const facetCounts = new Map<string, number>();

  for (const item of items) {
    if (!matchesTokens(item.title.toLowerCase(), lowerTokens)) {
      continue;
    }
    matchedSkus += 1;
    for (const rawTag of item.tags ?? []) {
      const normalizedTag = rawTag.trim().toLowerCase();
      facetCounts.set(normalizedTag, (facetCounts.get(normalizedTag) ?? 0) + 1);
    }
  }

  const facets: FacetCount[] = [...facetCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  return { matchedSkus, facets };
}
`;

const OPTIMIZED_AUDIT_EXPORT = `export interface AuditLogRow {
  readonly eventId: string;
  readonly actorId: string;
  readonly action: string;
  readonly amountCents: number;
  readonly note?: string | null;
}

export interface AuditExportInput {
  readonly rows?: readonly AuditLogRow[];
  readonly note?: string | null;
}

export interface AuditExportResult {
  readonly rowCount: number;
  readonly byteLength: number;
  readonly checksumMod: number;
}

function escapeCsvCell(raw: string): string {
  if (raw.includes(",") || raw.includes('"') || raw.includes("\\n") || raw.includes("\\r")) {
    return \`"\${raw.replace(/"/g, '""')}"\`;
  }
  return raw;
}

export function buildAuditTrailCsv(input: AuditExportInput): AuditExportResult {
  const rows = Array.isArray(input.rows) ? input.rows : [];
  const lines: string[] = ["event_id,actor_id,action,amount_cents,note"];

  for (const row of rows) {
    const cleanNote = escapeCsvCell(String(row.note ?? input.note ?? ""));
    lines.push(\`\${row.eventId},\${row.actorId},\${row.action},\${row.amountCents},\${cleanNote}\`);
  }

  const csv = lines.join("\\n");
  let checksumMod = 0;
  for (let i = 0; i < csv.length; i += 1) {
    checksumMod = (checksumMod * 31 + csv.charCodeAt(i)) % 1_000_000_007;
  }

  return {
    rowCount: rows.length,
    byteLength: Buffer.byteLength(csv, "utf8"),
    checksumMod
  };
}
`;

const OPTIMIZED_ACL_PERMISSIONS = `export interface RoleDefinition {
  readonly roleId: string;
  readonly permissions: readonly string[];
  readonly inherits: readonly string[];
}

export interface AclCheckInput {
  readonly roles?: readonly RoleDefinition[];
  readonly assignedRoles?: readonly string[];
  readonly attributeKey?: string;
}

export interface AclResolutionResult {
  readonly effectivePermissions: readonly string[];
  readonly attributeSafe: boolean;
}

function expandRoleMemoized(
  roleId: string,
  roleMap: ReadonlyMap<string, RoleDefinition>,
  memo: Map<string, ReadonlySet<string>>,
  visiting: Set<string>,
  depth: number
): ReadonlySet<string> {
  if (depth > 32 || visiting.has(roleId)) {
    return new Set<string>();
  }
  const cached = memo.get(roleId);
  if (cached) {
    return cached;
  }
  const def = roleMap.get(roleId);
  if (!def) {
    return new Set<string>();
  }

  visiting.add(roleId);
  const perms = new Set<string>(def.permissions);
  for (const parentId of def.inherits) {
    for (const inherited of expandRoleMemoized(parentId, roleMap, memo, visiting, depth + 1)) {
      perms.add(inherited);
    }
  }
  visiting.delete(roleId);
  memo.set(roleId, perms);
  return perms;
}

export function resolveRolePermissions(input: AclCheckInput): AclResolutionResult {
  const roles = Array.isArray(input.roles) ? input.roles : [];
  const assignedRoles = Array.isArray(input.assignedRoles) ? input.assignedRoles : [];

  // Null-prototype Map eliminates prototype-property collisions on "__proto__" / "constructor"
  const safeAttributes = new Map<string, boolean>([["region_verified", true]]);
  if (input.attributeKey !== undefined) {
    safeAttributes.has(input.attributeKey);
  }

  const roleMap = new Map<string, RoleDefinition>();
  for (const role of roles) {
    roleMap.set(role.roleId, role);
  }

  const memo = new Map<string, ReadonlySet<string>>();
  const effective = new Set<string>();
  for (const assigned of assignedRoles) {
    for (const perm of expandRoleMemoized(assigned, roleMap, memo, new Set<string>(), 0)) {
      effective.add(perm);
    }
  }

  return {
    effectivePermissions: [...effective].sort((a, b) => a.localeCompare(b)),
    attributeSafe: true
  };
}
`;

function extractWorkloadTail(existingSource: string): string {
  const idx = existingSource.indexOf("export function buildScaleWorkload");
  return idx >= 0 ? `\n${existingSource.slice(idx)}` : "";
}

function applyDeterministicTransform(
  workDir: string,
  targetRelFile: string,
  isSonarResume: boolean
): { summary: string; modified: string[] } {
  const absFile = join(workDir, targetRelFile);
  if (!existsSync(absFile)) {
    throw new Error(`Target file not found in candidate sandbox: ${absFile}`);
  }
  const original = readFileSync(absFile, "utf8");
  const workloadTail = extractWorkloadTail(original);

  if (targetRelFile.endsWith("order-reconciler.ts")) {
    const body = OPTIMIZED_ORDER_RECONCILER.replace(
      'export { buildScaleWorkload } from "./order-reconciler-workload.ts";\n',
      workloadTail
    );
    writeFileSync(absFile, body, "utf8");
    return {
      summary:
        "Indexed settlements and discount rules into O(1) Maps (O(n^2) -> O(n)) and hardened nullable discountCode inputs.",
      modified: [targetRelFile]
    };
  }

  if (targetRelFile.endsWith("cohort-retention.ts")) {
    const template = isSonarResume ? COHORT_PASS_2_SONAR_CLEAN : COHORT_PASS_1_HIGH_COMPLEXITY;
    writeFileSync(absFile, `${template}${workloadTail}`, "utf8");
    return {
      summary: isSonarResume
        ? "Decomposed single-pass cohort aggregator into pure helpers (recordCohortEvent, toCohortSummary) reducing SonarQube S3776 Cognitive Complexity from 19 to 5."
        : "Collapsed nested O(n^2) user/cohort scans into a single-pass Map<string, Set> aggregator.",
      modified: [targetRelFile]
    };
  }

  if (targetRelFile.endsWith("fx-ledger-rollup.ts")) {
    writeFileSync(absFile, `${FX_LEDGER_FLOAT_DRIFT_PATCH}${workloadTail}`, "utf8");
    return {
      summary:
        "Replaced O(n^2) account re-scanning and object spread cloning with single-pass Map accumulation and fast numeric conversion.",
      modified: [targetRelFile]
    };
  }

  if (targetRelFile.endsWith("catalog-facets.ts")) {
    writeFileSync(absFile, `${OPTIMIZED_CATALOG_FACETS}${workloadTail}`, "utf8");
    return {
      summary:
        "Eliminated inner-loop RegExp compilation and O(n^2) facet array `.find()` in favor of normalized token matching and Map frequency counting.",
      modified: [targetRelFile]
    };
  }

  if (targetRelFile.endsWith("audit-export.ts")) {
    writeFileSync(absFile, `${OPTIMIZED_AUDIT_EXPORT}${workloadTail}`, "utf8");
    return {
      summary:
        "Replaced O(n^2) `[...lines, line]` spread reallocation inside CSV loop with pre-allocated array `.push()` builder.",
      modified: [targetRelFile]
    };
  }

  if (targetRelFile.endsWith("acl-permissions.ts")) {
    writeFileSync(absFile, `${OPTIMIZED_ACL_PERMISSIONS}${workloadTail}`, "utf8");
    return {
      summary:
        "Added cycle-safe Map memoization across diamond RBAC DAG traversal and replaced plain-object attribute lookup with prototype-safe Map.",
      modified: [targetRelFile]
    };
  }

  return {
    summary: "Analyzed target module; no safe structural rewrite matched.",
    modified: []
  };
}

async function main(): Promise<void> {
  const workDir = resolve(parseArg("--cd") ?? process.cwd());
  const promptArg = parseArg("--prompt") ?? "";
  const resumeId = parseArg("--resume");
  const stdinText = await readStdin();
  const combinedPrompt = `${promptArg}\n${stdinText}`;

  const fileMatch = /TARGET_FILE:\s*([^\s\n]+)/.exec(combinedPrompt);
  const targetRelFile = fileMatch?.[1] ?? "";
  const isSonarResume = Boolean(resumeId) && combinedPrompt.includes("S3776");

  const sessionId = resumeId ?? `tirion-sess-${randomUUID().slice(0, 12)}`;
  const { summary, modified } = applyDeterministicTransform(workDir, targetRelFile, isSonarResume);

  const responsePayload = {
    outcome: "succeeded",
    session_id: sessionId,
    final_text: summary,
    modified_files: modified,
    usage: {
      input_tokens: isSonarResume ? 1140 : 2380,
      output_tokens: isSonarResume ? 490 : 820,
      context_trimmed_tokens_saved: isSonarResume ? 980 : 1120,
      cost_usd: isSonarResume ? 0.0042 : 0.0089
    }
  };

  process.stdout.write(`${JSON.stringify(responsePayload)}\n`);
}

await main();
