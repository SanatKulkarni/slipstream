import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveRolePermissions } from "../src/acl-permissions.ts";
import { buildAuditTrailCsv } from "../src/audit-export.ts";
import { computeCatalogFacets } from "../src/catalog-facets.ts";
import { computeCohortRetention } from "../src/cohort-retention.ts";
import { rollupMultiCurrencyLedger } from "../src/fx-ledger-rollup.ts";
import { reconcileOrders } from "../src/order-reconciler.ts";

describe("Fintech Order Engine — Daytime Unit Tests (Small Happy-Path Fixtures)", () => {
  it("reconciles 2 orders cleanly on happy-path data", () => {
    const res = reconcileOrders({
      invoices: [
        { orderId: "O-1", customerId: "C-1", subtotalCents: 1000, discountCode: "VIP10" },
        { orderId: "O-2", customerId: "C-2", subtotalCents: 2500 }
      ],
      settlements: [
        { settlementId: "S-1", orderId: "O-1", settledCents: 900 },
        { settlementId: "S-2", orderId: "O-2", settledCents: 2500 }
      ],
      discounts: [{ code: "VIP10", basisPoints: 1000 }]
    });
    assert.deepEqual(res, { matchedCount: 2, discrepancyCount: 0, netSettledCents: 3400 });
  });

  it("computes cohort retention on 3 sample events", () => {
    const res = computeCohortRetention({
      targetDayWindow: 7,
      events: [
        { userId: "U1", cohortMonth: "2026-12", dayOffset: 0, revenueCents: 100 },
        { userId: "U1", cohortMonth: "2026-12", dayOffset: 8, revenueCents: 200 },
        { userId: "U2", cohortMonth: "2026-12", dayOffset: 1, revenueCents: 50 }
      ]
    });
    assert.equal(res[0]?.retentionPct, 50);
    assert.equal(res[0]?.cohortRevenueCents, 350);
  });

  it("rolls up multi-currency ledger entries", () => {
    const res = rollupMultiCurrencyLedger({
      entries: [
        { entryId: "1", accountCode: "REV", amountMinor: 300, rateNumerator: 100, rateDenominator: 3 }
      ]
    });
    assert.equal(res.totalConvertedMinor, 10000);
  });

  it("aggregates catalog search facets, audit CSV digests, and RBAC permissions", () => {
    const facets = computeCatalogFacets({
      query: "wireless",
      items: [{ sku: "1", title: "Wireless Mouse", tags: ["Peripherals"], priceCents: 2999 }]
    });
    assert.equal(facets.matchedSkus, 1);

    const csv = buildAuditTrailCsv({
      rows: [{ eventId: "E1", actorId: "A1", action: "LOGIN", amountCents: 0, note: "clean" }]
    });
    assert.equal(csv.rowCount, 1);

    const acl = resolveRolePermissions({
      roles: [
        { roleId: "base", permissions: ["read"], inherits: [] },
        { roleId: "admin", permissions: ["write"], inherits: ["base"] }
      ],
      assignedRoles: ["admin"]
    });
    assert.deepEqual(acl.effectivePermissions, ["read", "write"]);
  });
});
