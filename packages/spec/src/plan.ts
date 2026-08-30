import type { Catalog, DimensionType } from "./types/catalog.js";
import { findDimension, findMeasure } from "./types/catalog.js";
import type { Filter, FilterOp } from "./types/spec.js";

/**
 * Rows a view will accept when the spec does not say. Low enough that
 * truncation is noticed here rather than by whatever cap the data source has.
 */
export const DEFAULT_ROW_LIMIT = 1_000;

export interface PlanColumn {
  /** Catalog dimension id, "Table.Column". */
  id: string;
  table: string;
  column: string;
  dataType: DimensionType;
  sortByColumn: string | null;
}

export interface PlanFilter {
  field: PlanColumn;
  op: FilterOp;
  values: Array<string | number | boolean>;
}

export interface PlanMeasure {
  id: string;
}

export interface PlanSort {
  /** Either a measure id or a dimension id that is also in groupBy. */
  by: string;
  kind: "measure" | "dimension";
  direction: "asc" | "desc";
}

/**
 * The intermediate representation between a validated spec and the data layer.
 *
 * It exists so the fixture adapter can answer the same question as the live one
 * without re-implementing DAX, and so the DAX text stays a pure function of the
 * plan and is therefore snapshot-testable.
 */
export interface QueryPlan {
  groupBy: PlanColumn[];
  /**
   * Columns added to the query only so the result can be ordered correctly —
   * a month-number behind a month-name. They are grouped by (1:1, so no extra
   * rows) and never rendered.
   */
  orderColumns: PlanColumn[];
  measures: PlanMeasure[];
  filters: PlanFilter[];
  sort: PlanSort | null;
  /** Rows we are willing to accept. We ask the source for limit + 1 to detect truncation. */
  limit: number;
}

/**
 * What compilation actually needs. Notably not the chart type — how a result is
 * drawn has no bearing on how it is queried, so a v0.2 block compiles through
 * exactly this function without pretending to be a v0.1 spec first.
 */
export interface PlanInput {
  measures: string[];
  groupBy: string[];
  filters: Filter[];
  sort?: { by: string; direction: "asc" | "desc" } | null;
  limit?: number | null;
}

export function toPlan(spec: PlanInput, catalog: Catalog): QueryPlan {
  const groupBy: PlanColumn[] = spec.groupBy.map((id) => {
    const dim = findDimension(catalog, id);
    if (!dim) throw new Error(`compile: dimension ${id} is not in the catalog — validation should have caught this.`);
    return {
      id: dim.id,
      table: dim.table,
      column: dim.column,
      dataType: dim.dataType,
      sortByColumn: dim.sortByColumn,
    };
  });

  const filters: PlanFilter[] = spec.filters.map((f) => {
    const dim = findDimension(catalog, f.field);
    if (!dim) throw new Error(`compile: filter field ${f.field} is not in the catalog.`);
    const values = Array.isArray(f.value) ? f.value : [f.value];
    return {
      field: {
        id: dim.id,
        table: dim.table,
        column: dim.column,
        dataType: dim.dataType,
        sortByColumn: dim.sortByColumn,
      },
      op: f.op,
      values,
    };
  });

  const measures = spec.measures.map((id) => {
    if (!findMeasure(catalog, id)) throw new Error(`compile: measure ${id} is not in the catalog.`);
    return { id };
  });

  const sort = resolveSort(spec, groupBy, catalog);

  return {
    groupBy,
    orderColumns: orderColumnsFor(sort, groupBy),
    measures,
    filters,
    sort,
    limit: spec.limit ?? DEFAULT_ROW_LIMIT,
  };
}

/**
 * When the ordering column has a sort-by column of its own, that column has to
 * be in the query for the ordering to mean anything. It is grouped 1:1 with the
 * column it sorts, so it adds no rows, and nothing renders it.
 */
function orderColumnsFor(sort: PlanSort | null, groupBy: PlanColumn[]): PlanColumn[] {
  if (!sort || sort.kind !== "dimension") return [];
  const target = groupBy.find((g) => g.id === sort.by);
  if (!target?.sortByColumn) return [];
  if (groupBy.some((g) => g.table === target.table && g.column === target.sortByColumn)) return [];
  return [
    {
      id: `${target.table}.${target.sortByColumn}`,
      table: target.table,
      column: target.sortByColumn,
      dataType: "number",
      sortByColumn: null,
    },
  ];
}

function resolveSort(spec: PlanInput, groupBy: PlanColumn[], catalog: Catalog): PlanSort | null {
  if (groupBy.length === 0) return null;

  if (spec.sort) {
    const kind = findMeasure(catalog, spec.sort.by) ? "measure" : "dimension";
    return { by: spec.sort.by, kind, direction: spec.sort.direction };
  }

  // A time axis reads left to right. Anything else reads biggest first.
  const time = groupBy.find((g) => {
    const dim = findDimension(catalog, g.id);
    return dim?.isTime === true;
  });
  if (time) return { by: time.id, kind: "dimension", direction: "asc" };

  const firstMeasure = spec.measures[0];
  if (!firstMeasure) return null;
  return { by: firstMeasure, kind: "measure", direction: "desc" };
}
