export interface CatalogItem {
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

/**
 * Computes search matches and tag facet counts across a product catalog.
 * Baseline bottleneck: recompiles dynamic RegExp objects on every item x token and scans facet list linearly.
 */
export function computeCatalogFacets(input: FacetSearchInput): FacetSearchOutput {
  const rawQuery = (input.query ?? "").trim();
  const tokens = rawQuery.length === 0 ? [] : rawQuery.split(/\s+/);
  const items = Array.isArray(input.items) ? input.items : [];

  let matchedSkus = 0;
  const facetList: Array<{ tag: string; count: number }> = [];

  for (const item of items) {
    let matchesAll = true;
    for (const token of tokens) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matcher = new RegExp(escaped, "i");
      if (!matcher.test(item.title)) {
        matchesAll = false;
      }
    }
    if (!matchesAll) {
      continue;
    }

    matchedSkus += 1;
    for (const rawTag of item.tags ?? []) {
      const normalizedTag = rawTag.trim().toLowerCase();
      const existing = facetList.find((f) => f.tag === normalizedTag);
      if (existing) {
        existing.count += 1;
      } else {
        facetList.push({ tag: normalizedTag, count: 1 });
      }
    }
  }

  facetList.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  return { matchedSkus, facets: facetList };
}

export function buildScaleWorkload(size: number): FacetSearchInput {
  const items: CatalogItem[] = Array.from({ length: size }, (_, idx) => ({
    sku: `SKU-${idx}`,
    title: `Wireless Pro-Max Edition Headset Series ${idx}`,
    tags: [`cat_${idx % 200}`, `brand_${idx % 80}`, "wireless"],
    priceCents: 4999 + (idx % 50) * 100
  }));
  return { query: "wireless edition", items };
}
