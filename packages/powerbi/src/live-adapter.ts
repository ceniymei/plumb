import { executeQuery } from "./rest.js";
import { config } from "./config.js";
import type { Cell, DataAdapter, QueryPlan, ResultRow, ResultSet } from "@ceniy/plumb-spec";
import { toDax } from "./dax/compile.js";

/**
 * The real thing: one executeQueries call, with the signed-in user's token.
 * RLS is applied by the semantic model. We never see the role, only the rows the
 * user is allowed to see — which is the correct division of responsibility.
 */
export class LiveAdapter implements DataAdapter {
  readonly mode = "live" as const;

  constructor(
    private readonly accessToken: string,
    readonly identity: string,
  ) {}

  async run(plan: QueryPlan): Promise<ResultSet> {
    const dax = toDax(plan);
    const result = await executeQuery(this.accessToken, dax);
    const rows = normalizeRows(result.rows, plan);

    // The API stops at whichever cap it hits first: 100k rows, 1M values, or
    // 15 MB. Any of them means we are looking at partial data.
    const columnCount = plan.groupBy.length + plan.measures.length;
    const truncated =
      rows.length > plan.limit ||
      rows.length >= config.limits.apiMaxRows ||
      rows.length * columnCount >= config.limits.apiMaxValues ||
      result.responseBytes >= config.limits.apiMaxBytes * 0.98;

    return {
      rows: rows.slice(0, plan.limit),
      truncated,
      elapsedMs: result.elapsedMs,
      bytes: result.responseBytes,
      identity: this.identity,
      rlsRole: null,
      query: dax,
    };
  }
}

/**
 * executeQueries returns column keys as `Table[Column]` for columns and
 * `[Measure]` for measures. Everything above the adapter speaks catalog ids, so
 * translate once, here, using the plan as the key map.
 */
export function normalizeRows(
  rows: Array<Record<string, Cell>>,
  plan: QueryPlan,
): ResultRow[] {
  const rename = new Map<string, string>();

  for (const g of [...plan.groupBy, ...plan.orderColumns]) {
    rename.set(`${g.table}[${g.column}]`, g.id);
    rename.set(`'${g.table}'[${g.column}]`, g.id);
    rename.set(`[${g.column}]`, g.id);
    rename.set(g.column, g.id);
  }
  for (const m of plan.measures) {
    rename.set(`[${m.id}]`, m.id);
    rename.set(m.id, m.id);
  }

  return rows.map((row) => {
    const out: ResultRow = {};
    for (const [key, value] of Object.entries(row)) {
      out[rename.get(key) ?? key] = value;
    }
    return out;
  });
}
