import { executeQuery, PowerBIError } from "./rest.js";
import { config } from "./config.js";
import type { Cell, DataAdapter, QueryPlan, ResultRow, ResultSet } from "@ceniy/plumb-spec";
import { toDax } from "./dax/compile.js";

/**
 * Where the token comes from.
 *
 * A string is right for a command that runs once and exits. A long-lived
 * process cannot use one: a Power BI token lasts about an hour, and a server
 * that captured its token at startup serves correct pages until lunchtime and
 * nothing but rejections afterwards — with no restart, no crash, and nothing in
 * the log to say why. So a caller that outlives its token passes a function
 * instead, and is asked again on every query.
 */
export type TokenSource = string | (() => Promise<string>);

/**
 * The real thing: one executeQueries call, with the signed-in user's token.
 * RLS is applied by the semantic model. We never see the role, only the rows the
 * user is allowed to see — which is the correct division of responsibility.
 */
export class LiveAdapter implements DataAdapter {
  readonly mode = "live" as const;

  constructor(
    private readonly token: TokenSource,
    readonly identity: string,
  ) {}

  async run(plan: QueryPlan): Promise<ResultSet> {
    const dax = toDax(plan);
    const accessToken = typeof this.token === "string" ? this.token : await this.token();

    let result;
    try {
      result = await executeQuery(accessToken, dax);
    } catch (err) {
      // Only the message survives into the page, so the diagnosis has to travel
      // inside it. A bare "failed with 403" is a status code, not an answer.
      if (err instanceof PowerBIError) throw new Error(`${err.message}. ${err.likelyCause}`);
      throw err;
    }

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
