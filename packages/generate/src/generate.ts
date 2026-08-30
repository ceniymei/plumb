import type { Catalog } from "@ceniy/plumb-spec";
import { findDimension } from "@ceniy/plumb-spec";
import { RefusalSchema, type GenerationResult, type Filter } from "@ceniy/plumb-spec";
import { SPEC_RESPONSE_SCHEMA, type WireResponse, type WireSpec } from "./wire-schema.js";
import { SYSTEM_PROMPT, buildUserMessage } from "./prompt.js";
import { complete } from "./client.js";

/**
 * Restores real types from the wire form.
 *
 * The model always sends filter values as strings; the semantic model's own
 * column type decides what they actually are. Doing it here, in code, means a
 * mistyped filter is a deterministic bug rather than a prompt-quality problem.
 */
function coerceFilters(wire: WireSpec, catalog: Catalog): Filter[] {
  return wire.filters.map((f) => {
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

    // "eq" carries a scalar; "in" carries the list.
    const value =
      f.op === "eq" || f.op === "gte" || f.op === "lte"
        ? (converted[0] ?? "")
        : converted;

    return { field: f.field, op: f.op, value } as Filter;
  });
}

export function wireToSpecCandidate(wire: WireSpec, catalog: Catalog, question: string): unknown {
  return {
    specVersion: "0.1",
    chart: wire.chart,
    measures: wire.measures,
    groupBy: wire.groupBy,
    filters: coerceFilters(wire, catalog),
    sort: wire.sort,
    limit: wire.limit,
    // Never trust the model to echo the question back faithfully.
    sourceQuestion: question,
  };
}

export interface GenerateOptions {
  temperature?: number;
  /** Echoed into the result so an eval run can record what produced it. */
  label?: string;
}

export interface GenerateOutput {
  /** Raw, pre-validation. Phase 4 is what decides whether this is usable. */
  candidate: unknown;
  result: GenerationResult;
  promptTokens: number | null;
  completionTokens: number | null;
  elapsedMs: number;
}

export async function generateSpec(
  catalog: Catalog,
  question: string,
  opts: GenerateOptions = {},
): Promise<GenerateOutput> {
  const started = Date.now();

  const content = await complete({
    system: SYSTEM_PROMPT,
    user: buildUserMessage(catalog, question),
    schema: SPEC_RESPONSE_SCHEMA,
    temperature: opts.temperature,
  });

  const elapsedMs = Date.now() - started;
  const wire = JSON.parse(content) as WireResponse;

  if (wire.status === "refusal" || (!wire.spec && wire.refusal)) {
    const refusal = RefusalSchema.parse(wire.refusal ?? { reason: "too_ambiguous", message: "No spec produced.", missing: [] });
    return {
      candidate: wire,
      result: { status: "refusal", refusal, raw: wire },
      promptTokens: null,
      completionTokens: null,
      elapsedMs,
    };
  }

  if (!wire.spec) {
    throw new Error('Model returned status "spec" with a null spec.');
  }

  const candidate = wireToSpecCandidate(wire.spec, catalog, question);

  return {
    candidate,
    // Deliberately unvalidated here. Validation is Phase 4's job and it must be
    // the only thing standing between this and the data layer.
    result: { status: "spec", spec: candidate as never, raw: wire },
    promptTokens: null,
    completionTokens: null,
    elapsedMs,
  };
}
