export interface OrderInvoice {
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


export function buildScaleWorkload(size: number): ReconcileInput {
  const discounts: DiscountRule[] = Array.from({ length: Math.min(200, size) }, (_, idx) => ({
    code: `PROMO_${idx}`,
    basisPoints: 500 + (idx % 10) * 100
  }));

  const invoices: OrderInvoice[] = Array.from({ length: size }, (_, idx) => ({
    orderId: `ORD-${idx}`,
    customerId: `CUST-${idx % 250}`,
    subtotalCents: 1000 + (idx % 97) * 100,
    discountCode: idx % 3 === 0 ? `PROMO_${idx % discounts.length}` : undefined
  }));

  // Reverse order forces worst-case O(n^2) linear scan on `.find()`.
  const settlements: PaymentSettlement[] = [...invoices].reverse().map((inv, idx) => ({
    settlementId: `SET-${idx}`,
    orderId: inv.orderId,
    settledCents: inv.subtotalCents
  }));

  return { invoices, settlements, discounts };
}
