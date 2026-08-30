import type { Catalog } from "@ceniy/plumb-spec";
import { findDimension } from "@ceniy/plumb-spec";
import type { Filter, Refusal } from "@ceniy/plumb-spec";
import { RefusalSchema } from "@ceniy/plumb-spec";
import { REPORT_RESPONSE_SCHEMA, type WireBlock, type WireReport, type WireReportFilter, type WireReportResponse } from "./report-schema.js";
import { REPORT_SYSTEM_PROMPT, buildReportMessage } from "./report-prompt.js";
import { complete } from "./client.js";

/**
 * Natural language to a v0.2 report.
 *
 * The wire form is deliberately flat — every block carries every field — so the
 * narrowing to real block shapes happens here, in code, where it can be read and
 * tested. Nothing about the safety model changes: this still produces a
 * candidate, and Phase 4 still stands between it and the data layer.
 */

function coerceFilters(wire: WireReportFilter[], catalog: Catalog): Filter[] {
  return wire.map((f) => {
    const dim = findDimension(catalog, f.field);
    const converted = f.value.map((raw) => {
      if (!dim) return raw;
      if (dim.dataType === "number") {
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
      }
      if (dim.dataType === "boolean") return raw.toLowerCase() === "true";
      return raw;
    });

    const value = f.op === "in" ? converted : (converted[0] ?? "");
    return { field: f.field, op: f.op, value } as Filter;
  });
}

/** Drops the fields that do not belong to this block's type, rather than trusting them to be null. */
function narrowBlock(wire: WireBlock, catalog: Catalog): unknown {
  const common = {
    title: wire.title,
    width: wire.width,
    filters: coerceFilters(wire.filters, catalog),
  };

  if (wire.type === "kpi") {
    return { ...common, type: "kpi", measures: wire.measures };
  }

  if (wire.type === "table") {
    return {
      ...common,
      type: "table",
      measures: wire.measures,
      groupBy: wire.groupBy,
      sort: wire.sort,
      limit: wire.limit,
    };
  }

  return {
    ...common,
    type: "chart",
    // A chart block with a null chart type is malformed; let the schema say so
    // rather than quietly picking one.
    chart: wire.chart,
    measures: wire.measures,
    groupBy: wire.groupBy,
    sort: wire.sort,
    limit: wire.limit,
  };
}

export function wireToReportCandidate(wire: WireReport, catalog: Catalog, question: string): unknown {
  return {
    specVersion: "0.2",
    title: wire.title,
    subtitle: wire.subtitle,
    parameter: wire.parameter,
    filters: coerceFilters(wire.filters, catalog),
    blocks: wire.blocks.map((b) => narrowBlock(b, catalog)),
    // Never trust the model to echo the question back faithfully.
    sourceQuestion: question,
  };
}

export type ReportGeneration =
  | { status: "report"; candidate: unknown; elapsedMs: number }
  | { status: "refusal"; refusal: Refusal; elapsedMs: number };

export async function generateReport(catalog: Catalog, question: string): Promise<ReportGeneration> {
  const started = Date.now();

  const content = await complete({
    system: REPORT_SYSTEM_PROMPT,
    user: buildReportMessage(catalog, question),
    schema: REPORT_RESPONSE_SCHEMA,
  });

  const elapsedMs = Date.now() - started;
  const wire = JSON.parse(content) as WireReportResponse;

  if (wire.status === "refusal" || (!wire.report && wire.refusal)) {
    const refusal = RefusalSchema.parse(
      wire.refusal ?? { reason: "too_ambiguous", message: "No report produced.", missing: [] },
    );
    return { status: "refusal", refusal, elapsedMs };
  }

  if (!wire.report) throw new Error('Model returned status "report" with a null report.');

  return { status: "report", candidate: wireToReportCandidate(wire.report, catalog, question), elapsedMs };
}
