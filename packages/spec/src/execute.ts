import type { Catalog } from "./types/catalog.js";
import type { Block, ReportDoc } from "./types/report.js";
import type { BlockResult, ReportResult } from "./result.js";
import type { DataAdapter, ResultSet } from "./adapter.js";
import type { QueryPlan } from "./plan.js";
import { toPlan } from "./plan.js";
import { toValidatable, parameterValues } from "./validate/validate-report.js";

/**
 * Runs a report: one DAX query per block, concurrently, with identical queries
 * shared.
 *
 * The API takes one query per call, so a six-block page is six calls. Running
 * them in sequence would make the page four times slower than it needs to be for
 * no reason, and "total latency for a realistic multi-chart page" is one of the
 * questions the review actually asked.
 */

function planFor(report: ReportDoc, block: Block, catalog: Catalog, parameterValue?: string): QueryPlan {
  // The same merged shape that was validated, compiled directly. The chart type
  // is deliberately absent: it decides how a result is drawn, never how it is
  // fetched.
  const v = toValidatable(report, block, parameterValue);
  return toPlan({ measures: v.measures, groupBy: v.groupBy, filters: v.filters, sort: v.sort, limit: v.limit }, catalog);
}

export async function executeReport(args: {
  report: ReportDoc;
  catalog: Catalog;
  adapter: DataAdapter;
  concurrency?: number;
  /**
   * Run the page for one parameter value only.
   *
   * A file has to carry every value because there is nobody to ask later. A
   * served page does not: it runs the six queries the reader actually wanted,
   * not the twenty-four that cover every choice they might make.
   */
  parameterValue?: string;
}): Promise<ReportResult> {
  const { report, catalog, adapter } = args;
  const concurrency = args.concurrency ?? 4;
  const started = Date.now();

  // A parameter turns one page into one page per value. Deduplication runs
  // across the whole set, not per value, because a block that ignores the
  // parameter — say a company-wide total — asks the same question every time
  // and should only be asked once.
  const values = parameterValues(report, catalog);
  const selections: Array<string | undefined> = !report.parameter || values.length === 0
    ? [undefined]
    : args.parameterValue !== undefined
      ? [values.includes(args.parameterValue) ? args.parameterValue : values[0]!]
      : values;

  interface Prepared {
    selection: string | undefined;
    block: Block;
    plan: QueryPlan;
  }

  const prepared: Prepared[] = selections.flatMap((selection) =>
    report.blocks.map((block) => {
      return { selection, block, plan: planFor(report, block, catalog, selection) };
    }),
  );

  // Identical plans are identical questions, so ask each one once. Comparing
  // plans rather than compiled query text keeps this true for any adapter.
  const key = (p: QueryPlan) => JSON.stringify(p);
  const byPlan = new Map<string, Prepared[]>();
  for (const item of prepared) {
    byPlan.set(key(item.plan), [...(byPlan.get(key(item.plan)) ?? []), item]);
  }

  const results = new Map<string, { result?: ResultSet; error?: string }>();
  const distinct = [...byPlan.keys()];

  for (let i = 0; i < distinct.length; i += concurrency) {
    await Promise.all(
      distinct.slice(i, i + concurrency).map(async (planKey) => {
        const plan = byPlan.get(planKey)![0]!.plan;
        try {
          results.set(planKey, { result: await adapter.run(plan) });
        } catch (err) {
          // One failed block must not take the page down with it: the rest of
          // the report is still true, and the gap is reported where it happened.
          results.set(planKey, { error: err instanceof Error ? err.message : String(err) });
        }
      }),
    );
  }

  const seen = new Set<string>();
  const toBlockResult = ({ block, plan }: Prepared): BlockResult => {
    const planKey = key(plan);
    const outcome = results.get(planKey)!;
    const shared = seen.has(planKey);
    seen.add(planKey);

    return {
      block,
      plan,
      shared,
      error: outcome.error ?? null,
      result:
        outcome.result ??
        ({ rows: [], truncated: false, elapsedMs: 0, bytes: 0, identity: adapter.identity, rlsRole: null, query: "" } as ResultSet),
    };
  };

  const variants = selections.map((selection) => ({
    value: selection ?? "",
    blocks: prepared.filter((p) => p.selection === selection).map(toBlockResult),
  }));

  return {
    blocks: variants[0]!.blocks,
    variants: report.parameter && values.length > 0 ? variants : [],
    elapsedMs: Date.now() - started,
    queriesIssued: distinct.length,
    identity: adapter.identity,
  };
}
