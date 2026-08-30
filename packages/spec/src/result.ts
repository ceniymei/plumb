import type { Block } from "./types/report.js";
import type { QueryPlan } from "./plan.js";
import type { ResultSet } from "./adapter.js";

/**
 * What running a report produces.
 *
 * It lives here, not with the executor, because it is the handover between two
 * replaceable halves: something fetches the numbers, something else draws them,
 * and neither should have to import the other.
 */
export interface BlockResult {
  block: Block;
  plan: QueryPlan;
  result: ResultSet;
  /** True when this block reused another block's query rather than issuing one. */
  shared: boolean;
  error: string | null;
}

export interface ReportResult {
  /** Results for the selected value — or the only results, when there is no parameter. */
  blocks: BlockResult[];
  /**
   * One entry per parameter value, in the order the control offers them.
   * Empty when the report has no parameter.
   */
  variants: Array<{ value: string; blocks: BlockResult[] }>;
  /** Wall clock for the whole page, which is not the sum of the parts. */
  elapsedMs: number;
  queriesIssued: number;
  identity: string;
}
