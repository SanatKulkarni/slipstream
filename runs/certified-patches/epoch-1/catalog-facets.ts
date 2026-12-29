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
  const lowerTokens = rawQuery.length === 0 ? [] : rawQuery.split(/\s+/);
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

export function buildScaleWorkload(size: number): FacetSearchInput {
  const items: CatalogItem[] = Array.from({ length: size }, (_, idx) => ({
    sku: `SKU-${idx}`,
    title: `Wireless Pro-Max Edition Headset Series ${idx}`,
    tags: [`cat_${idx % 200}`, `brand_${idx % 80}`, "wireless"],
    priceCents: 4999 + (idx % 50) * 100
  }));
  return { query: "wireless edition", items };
}
