/**
 * The catalog is the ONLY vocabulary the language model is allowed to use.
 * Phase 2.3 of the checklist: measure id, display name, description, and the
 * dimensions available for grouping.
 */

export type MeasureKind = "number" | "integer" | "currency" | "percent";
export type DimensionType = "string" | "number" | "date" | "boolean";

export interface CatalogMeasure {
  /** The reference used inside a spec. Readable, and unique per model. */
  id: string;
  /**
   * An identifier the source promises not to change when the object is renamed.
   * Power BI calls it a lineage tag; another source would supply its own.
   *
   * `null` means the source could not give one, which is worth knowing rather
   * than papering over: a saved spec that has no stable id can only be rebound
   * by name, and a name is exactly the thing that moves.
   */
  stableId: string | null;
  name: string;
  description: string | null;
  /** Home table, informational only — DAX references measures unqualified. */
  table: string;
  kind: MeasureKind;
  formatString: string | null;
}

export interface CatalogDimension {
  /** The reference used inside a spec, always "Table.Column". */
  id: string;
  /** See `CatalogMeasure.stableId`. */
  stableId: string | null;
  table: string;
  column: string;
  name: string;
  description: string | null;
  dataType: DimensionType;
  /** True when the column has a meaningful order (dates, ordered ints). Gates line charts — checklist 4.3. */
  orderable: boolean;
  /**
   * The column the model sorts this one by, if any. A month name sorts
   * alphabetically unless you honour this, which puts April before January on
   * every line chart in the model.
   */
  sortByColumn: string | null;
  /** A time dimension is the default x axis for "over time" questions. */
  isTime: boolean;
  /**
   * Distinct values, used for (a) helping the model match the user's wording to
   * real values and (b) plausibility checks on filters.
   */
  sampleValues: string[];
  /**
   * True only when `sampleValues` is the column's entire domain. A filter on a
   * value outside a *complete* list is a hard validation failure; on an
   * incomplete list it cannot be, because the value may simply be one we did
   * not sample. Getting this wrong rejects perfectly good specs.
   */
  sampleValuesComplete: boolean;
}

export type CatalogSource =
  | "xmla-discover"
  | "fabric-tmdl"
  | "info-dax"
  | "manual"
  | "fixture";

export interface CatalogRelationship {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  isActive: boolean;
}

export interface Catalog {
  modelId: string;
  modelName: string;
  retrievedAt: string;
  source: CatalogSource;
  /** Which identity the metadata was read with — checklist 2.2 depends on this. */
  retrievedAs: "user" | "service-identity" | "n/a";
  measures: CatalogMeasure[];
  dimensions: CatalogDimension[];
  /**
   * How the tables join. Without this, a dimension can be grouped by while
   * having no filtering effect on a measure, and every group silently shows the
   * grand total — wrong numbers that look entirely plausible.
   *
   * Empty means "not retrieved", which is different from "none exist"; see
   * `relationshipsKnown`.
   */
  relationships: CatalogRelationship[];
  relationshipsKnown: boolean;
  /** Checklist 2.4 — thin metadata shows up as failures in Phase 6. */
  warnings: string[];
}

/**
 * Can filtering reach `measureTable` from `dimensionTable`? Direction is ignored
 * on purpose: a POC does not need to model cross-filter direction, and treating
 * the graph as undirected errs towards allowing rather than blocking.
 */
export function tablesAreRelated(catalog: Catalog, dimensionTable: string, measureTable: string): boolean {
  if (dimensionTable === measureTable) return true;

  const neighbours = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a)!.add(b);
  };
  for (const r of catalog.relationships) {
    if (!r.isActive) continue;
    link(r.fromTable, r.toTable);
    link(r.toTable, r.fromTable);
  }

  const seen = new Set([dimensionTable]);
  const queue = [dimensionTable];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of neighbours.get(current) ?? []) {
      if (next === measureTable) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

export function findMeasure(catalog: Catalog, id: string): CatalogMeasure | undefined {
  return catalog.measures.find((m) => m.id === id);
}

export function findDimension(catalog: Catalog, id: string): CatalogDimension | undefined {
  return catalog.dimensions.find((d) => d.id === id);
}
