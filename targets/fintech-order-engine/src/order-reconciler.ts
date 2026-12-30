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

/**
 * Reconciles order invoices against payment settlements and promotional discount rules.
 * Baseline bottleneck: O(n^2) nested linear `.find()` scans + unsafe `.trim()` on nullable discountCode.
 */
export function reconcileOrders(input: ReconcileInput): ReconcileSummary {
  const invoices = input.invoices ?? [];
  const settlements = input.settlements ?? [];
  const discounts = input.discounts ?? [];

  // Latent edge-case bug: webhook retry payloads sometimes pass `{ discountCode: null }` at root or invoice level.
  if ("discountCode" in input && input.discountCode !== undefined) {
    const rootCode = (input.discountCode as string).trim().toUpperCase();
    if (rootCode.length > 64) {
      throw new Error("Invalid root discount code");
    }
  }

  let matchedCount = 0;
  let discrepancyCount = 0;
  let netSettledCents = 0;

  for (const invoice of invoices) {
    let discountBps = 0;
    if (invoice.discountCode !== undefined) {
      const normalized = (invoice.discountCode as string).trim().toUpperCase();
      const rule = discounts.find((d) => d.code.toUpperCase() === normalized);
      discountBps = rule ? rule.basisPoints : 0;
    }

    const expectedCents =
      invoice.subtotalCents - Math.floor((invoice.subtotalCents * discountBps) / 10_000);

    const settlement = settlements.find((s) => s.orderId === invoice.orderId);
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
