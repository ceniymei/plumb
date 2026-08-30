import type { Catalog, PlanColumn, PlanFilter, PlanSort, QueryPlan, ReportSpec } from "@ceniy/plumb-spec";
import { toPlan } from "@ceniy/plumb-spec";
import { daxBoolean, daxColumn, daxDate, daxMeasure, daxNameLiteral, daxNumber, daxString } from "./escape.js";

/**
 * Spec -> plan -> one DAX statement.
 *
 * One query per chart, because the API takes one query per call and returns one
 * table per query. Nothing here interpolates user text into anything except a
 * quoted literal; every identifier comes from the catalog.
 */

function literal(value: string | number | boolean, dataType: PlanColumn["dataType"]): string {
  if (dataType === "date") return daxDate(String(value));
  if (dataType === "number") return daxNumber(Number(value));
  if (dataType === "boolean") return daxBoolean(Boolean(value));
  return daxString(String(value));
}

function filterExpression(filter: PlanFilter): string {
  const col = daxColumn(filter.field.table, filter.field.column);

  if (filter.op === "eq" || filter.op === "in") {
    const values = filter.values.map((v) => literal(v, filter.field.dataType));
    // TREATAS applies a value list as a filter without touching the rest of the
    // filter context, and it cannot carry an expression.
    return `TREATAS({ ${values.join(", ")} }, ${col})`;
  }

  const first = filter.values[0];
  if (first === undefined) throw new Error(`compile: ${filter.op} filter on ${filter.field.id} has no value.`);
  const op = filter.op === "gte" ? ">=" : "<=";
  return `FILTER(ALL(${col}), ${col} ${op} ${literal(first, filter.field.dataType)})`;
}

function sortExpression(sort: PlanSort, plan: QueryPlan): string {
  if (sort.kind === "measure") return daxMeasure(sort.by);
  const col = plan.groupBy.find((g) => g.id === sort.by);
  if (!col) throw new Error(`compile: sort dimension ${sort.by} is not in groupBy.`);
  // Order by the model's own sort column when it has one — otherwise a month
  // name sorts alphabetically and April lands before January.
  const surrogate = plan.orderColumns.find((c) => c.table === col.table && c.column === col.sortByColumn);
  return surrogate ? daxColumn(surrogate.table, surrogate.column) : daxColumn(col.table, col.column);
}

export function toDax(plan: QueryPlan): string {
  const measureArgs = plan.measures.map((m) => `${daxNameLiteral(m.id)}, ${daxMeasure(m.id)}`);

  // No grouping: a single row of totals.
  if (plan.groupBy.length === 0) {
    const row = `ROW(\n    ${measureArgs.join(",\n    ")}\n  )`;
    if (plan.filters.length === 0) return `EVALUATE\n  ${row}`;
    const filters = plan.filters.map(filterExpression).map((f) => `    ${f}`).join(",\n");
    return `EVALUATE\n  CALCULATETABLE(\n  ${row},\n${filters}\n  )`;
  }

  const parts: string[] = [
    ...plan.groupBy.map((g) => daxColumn(g.table, g.column)),
    ...plan.orderColumns.map((g) => daxColumn(g.table, g.column)),
    ...plan.filters.map(filterExpression),
    ...measureArgs,
  ];

  const summarize = `SUMMARIZECOLUMNS(\n      ${parts.join(",\n      ")}\n    )`;

  // Ask for one row more than we will keep, so truncation is detected rather than
  // silently charted. Checklist 5.3.
  const fetchRows = plan.limit + 1;

  if (!plan.sort) {
    return `EVALUATE\n  TOPN(${fetchRows}, ${summarize})`;
  }

  const orderExpr = sortExpression(plan.sort, plan);
  const dir = plan.sort.direction === "asc" ? "ASC" : "DESC";

  return [
    "EVALUATE",
    `  TOPN(`,
    `    ${fetchRows},`,
    `    ${summarize},`,
    `    ${orderExpr}, ${dir}`,
    `  )`,
    `ORDER BY ${orderExpr} ${dir}`,
  ].join("\n");
}

export function compile(spec: ReportSpec, catalog: Catalog): { plan: QueryPlan; dax: string } {
  const plan = toPlan(spec, catalog);
  return { plan, dax: toDax(plan) };
}
