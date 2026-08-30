import type { Catalog } from "@ceniy/plumb-spec";
import type { Refusal, ReportSpec } from "@ceniy/plumb-spec";
import type { DataAdapter, ResultSet } from "@ceniy/plumb-spec";
import { generateSpec } from "./nl2spec/generate.js";
import { validateSpec, type ValidationError } from "@ceniy/plumb-spec";
import { compile } from "@ceniy/plumb-powerbi";
import { renderRefusal, renderReport, renderValidationFailure } from "@ceniy/plumb-render";
import type { ReportDoc } from "@ceniy/plumb-spec";
import { generateReport } from "./nl2spec/generate-report.js";
import { validateReport } from "@ceniy/plumb-spec";
import { executeReport, type ReportResult } from "@ceniy/plumb-spec";
import { renderReportPage } from "@ceniy/plumb-render";

/**
 * question -> spec -> validation -> DAX -> data -> HTML.
 *
 * Written as one linear function on purpose. The order of these four steps is
 * the security property, and it should be readable in one screen: generation
 * cannot skip validation, and nothing but the compiler talks to the data layer.
 */

export type PipelineOutcome =
  | { kind: "report"; spec: ReportSpec; result: ResultSet; html: string; timings: Timings }
  | { kind: "refusal"; refusal: Refusal; html: string; timings: Timings }
  | { kind: "invalid"; errors: ValidationError[]; candidate: unknown; html: string; timings: Timings };

export interface Timings {
  generateMs: number;
  queryMs: number;
  totalMs: number;
}

export async function answerQuestion(args: {
  question: string;
  catalog: Catalog;
  adapter: DataAdapter;
}): Promise<PipelineOutcome> {
  const startedAt = Date.now();

  // 1. Generate. The output is a candidate, nothing more.
  const generated = await generateSpec(args.catalog, args.question);

  if (generated.result.status === "refusal") {
    return {
      kind: "refusal",
      refusal: generated.result.refusal,
      html: renderRefusal(args.question, generated.result.refusal),
      timings: { generateMs: generated.elapsedMs, queryMs: 0, totalMs: Date.now() - startedAt },
    };
  }

  // 2. Validate in code. Nothing reaches the data layer without passing this.
  const validation = validateSpec(generated.candidate, args.catalog);
  if (!validation.ok) {
    return {
      kind: "invalid",
      errors: validation.errors,
      candidate: generated.candidate,
      html: renderValidationFailure(args.question, validation.errors, generated.candidate),
      timings: { generateMs: generated.elapsedMs, queryMs: 0, totalMs: Date.now() - startedAt },
    };
  }

  // 3. Compile to exactly one DAX statement and 4. run it as the signed-in user.
  const { plan } = compile(validation.spec, args.catalog);
  const result = await args.adapter.run(plan);

  return {
    kind: "report",
    spec: validation.spec,
    result,
    html: await renderReport({ spec: validation.spec, catalog: args.catalog, result, limit: plan.limit }),
    timings: { generateMs: generated.elapsedMs, queryMs: result.elapsedMs, totalMs: Date.now() - startedAt },
  };
}

// ---------------------------------------------------------------------------
// v0.2 — a report rather than a single chart
// ---------------------------------------------------------------------------

export type ReportOutcome =
  | { kind: "report"; report: ReportDoc; results: ReportResult; html: string; timings: Timings }
  | { kind: "refusal"; refusal: Refusal; html: string; timings: Timings }
  | { kind: "invalid"; errors: ValidationError[]; candidate: unknown; html: string; timings: Timings };

/**
 * Same four steps as a single chart, same order, same guarantees. The only
 * difference is that step three compiles several queries instead of one, and
 * step four runs them together.
 */
export async function answerWithReport(args: {
  question: string;
  catalog: Catalog;
  adapter: DataAdapter;
}): Promise<ReportOutcome> {
  const startedAt = Date.now();

  const generated = await generateReport(args.catalog, args.question);

  if (generated.status === "refusal") {
    return {
      kind: "refusal",
      refusal: generated.refusal,
      html: renderRefusal(args.question, generated.refusal),
      timings: { generateMs: generated.elapsedMs, queryMs: 0, totalMs: Date.now() - startedAt },
    };
  }

  const validation = validateReport(generated.candidate, args.catalog);
  if (!validation.ok) {
    return {
      kind: "invalid",
      errors: validation.errors,
      candidate: generated.candidate,
      html: renderValidationFailure(args.question, validation.errors, generated.candidate),
      timings: { generateMs: generated.elapsedMs, queryMs: 0, totalMs: Date.now() - startedAt },
    };
  }

  const results = await executeReport({ report: validation.report, catalog: args.catalog, adapter: args.adapter });

  return {
    kind: "report",
    report: validation.report,
    results,
    html: await renderReportPage({ report: validation.report, catalog: args.catalog, results }),
    timings: { generateMs: generated.elapsedMs, queryMs: results.elapsedMs, totalMs: Date.now() - startedAt },
  };
}
