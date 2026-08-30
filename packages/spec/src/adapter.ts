import type { QueryPlan } from "./plan.js";

export type Cell = string | number | boolean | null;
/** Keys are catalog ids: dimension ids ("Region.Region") and measure ids ("Total Sales"). */
export type ResultRow = Record<string, Cell>;

export interface ResultSet {
  rows: ResultRow[];
  /** True when the source had more rows than the plan's limit. Never chart this silently. */
  truncated: boolean;
  elapsedMs: number;
  bytes: number;
  /** Who the query actually ran as. Printed on every result, because it determines the numbers. */
  identity: string;
  /** The RLS role in effect, when the adapter can know it. Live Power BI cannot tell us. */
  rlsRole: string | null;
  /**
   * The query the adapter actually issued, in whatever language it speaks.
   * Surfaced in the report so a number can always be traced back to a query.
   */
  query: string;
}

export interface DataAdapter {
  readonly mode: "fixture" | "live";
  readonly identity: string;
  /**
   * Compiling the plan is the adapter's job, not the caller's. That is what lets
   * everything above this interface stay ignorant of DAX, SQL or anything else.
   */
  run(plan: QueryPlan): Promise<ResultSet>;
}
