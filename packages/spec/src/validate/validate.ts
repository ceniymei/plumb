import type { Catalog } from "../types/catalog.js";
import { findDimension, findMeasure, tablesAreRelated } from "../types/catalog.js";
import { ReportSpecSchema, type Filter, type ReportSpec } from "../types/spec.js";

/**
 * Phase 4 — the gate between generation and the data layer.
 *
 * This is code, not prompt. A prompt is a request; this is a rule. Nothing
 * reaches executeQueries without passing every check here, and every failure
 * names the rule that tripped, because "could not build this" tells you nothing
 * when you are reading 20 evaluation results.
 */

export type ValidationRule =
  | "4.1-unknown-measure"
  | "4.1-unknown-dimension"
  | "4.1-unrelated-dimension"
  | "4.2-expression-in-spec"
  | "4.3-chart-shape"
  | "4.3-axis-scale"
  | "4.4-filter-type"
  | "4.4-parameter-domain"
  | "4.5-sort-target"
  | "4.5-shape"
  | "4.5-title-claim"
  | "schema";

export interface ValidationError {
  rule: ValidationRule;
  message: string;
  /** JSON path into the spec, so a UI can point at the offending field. */
  path: string;
}

export type ValidationResult =
  | { ok: true; spec: ReportSpec }
  | { ok: false; errors: ValidationError[] };

/**
 * 4.2 — the spec schema is `.strict()`, so unknown keys are already rejected.
 * This catches the subtler case: a *known* field carrying a calculation, e.g. a
 * measure id of "SUM(Sales[Amount])" or a filter value of "TODAY()-30".
 */
const EXPRESSION_SIGNALS = [
  /\b(CALCULATE|SUMX?|AVERAGEX?|COUNTX?|DIVIDE|FILTER|ALL|VALUES|DATEADD|SAMEPERIODLASTYEAR|TOTALYTD|EVALUATE|VAR|RETURN|SELECTCOLUMNS|ADDCOLUMNS|SUMMARIZE)\s*\(/i,
  /\[[^\]]+\]\s*[-+*/]/,
  /^\s*=/,
  /\|\||&&/,
];

function looksLikeExpression(value: string): boolean {
  return EXPRESSION_SIGNALS.some((re) => re.test(value));
}

/**
 * The shape every rule below actually needs. A v0.1 spec is one of these; so is
 * each block of a v0.2 report once the report's filters have been merged in.
 *
 * Both go through the same function on purpose: a validation layer that exists
 * in two copies is a validation layer with two behaviours, and the second one is
 * always the weaker.
 */
export interface Validatable {
  chart: "line" | "bar" | "donut" | "table";
  measures: string[];
  groupBy: string[];
  filters: Filter[];
  sort?: { by: string; direction: "asc" | "desc" } | null;
  limit?: number | null;
}

export function validateSpec(input: unknown, catalog: Catalog): ValidationResult {
  const parsed = ReportSpecSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        rule: "schema" as const,
        path: issue.path.join(".") || "(root)",
        message: issue.message,
      })),
    };
  }

  const errors = checkRules(parsed.data, catalog, "");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, spec: parsed.data };
}

/** Applies rules 4.1 to 4.5. `prefix` locates the errors inside a larger document. */
export function checkRules(spec: Validatable, catalog: Catalog, prefix = ""): ValidationError[] {
  const errors: ValidationError[] = [];
  const at = (path: string) => `${prefix}${path}`;

  // ---- 4.1 every id exists in the catalog -------------------------------
  spec.measures.forEach((id, i) => {
    if (!findMeasure(catalog, id)) {
      errors.push({
        rule: "4.1-unknown-measure",
        path: at(`measures.${i}`),
        message: `Measure "${id}" is not in the semantic model. Available: ${catalog.measures.map((m) => m.id).join(", ")}`,
      });
    }
  });

  spec.groupBy.forEach((id, i) => {
    if (!findDimension(catalog, id)) {
      errors.push({
        rule: "4.1-unknown-dimension",
        path: at(`groupBy.${i}`),
        message: `Dimension "${id}" is not in the semantic model.`,
      });
    }
  });

  spec.filters.forEach((f, i) => {
    if (!findDimension(catalog, f.field)) {
      errors.push({
        rule: "4.1-unknown-dimension",
        path: at(`filters.${i}.field`),
        message: `Filter field "${f.field}" is not in the semantic model.`,
      });
    }
  });

  // ---- 4.1b the dimension must actually filter the measure ---------------
  // Grouping by a table with no join path to the measure does not error. It
  // returns the grand total against every group, which is the most dangerous
  // output this system can produce: confident, well-formatted and wrong.
  if (catalog.relationshipsKnown) {
    const measureTables = [...new Set(spec.measures.map((id) => findMeasure(catalog, id)?.table).filter(Boolean))] as string[];

    for (const [i, id] of [...spec.groupBy.entries()]) {
      const dim = findDimension(catalog, id);
      if (!dim) continue;
      const unreachable = measureTables.filter((table) => !tablesAreRelated(catalog, dim.table, table));
      if (unreachable.length > 0) {
        errors.push({
          rule: "4.1-unrelated-dimension",
          path: at(`groupBy.${i}`),
          message:
            `"${dim.id}" has no relationship path to ${unreachable.join(", ")}, so grouping by it would not ` +
            `filter the measure - every group would show the same grand total. This is a gap in the semantic ` +
            `model, not in the question.`,
        });
      }
    }

    for (const [i, filter] of [...spec.filters.entries()]) {
      const dim = findDimension(catalog, filter.field);
      if (!dim) continue;
      const unreachable = measureTables.filter((table) => !tablesAreRelated(catalog, dim.table, table));
      if (unreachable.length > 0) {
        errors.push({
          rule: "4.1-unrelated-dimension",
          path: at(`filters.${i}.field`),
          message: `Filtering on "${dim.id}" would have no effect on ${unreachable.join(", ")} - the tables are not related in the model.`,
        });
      }
    }
  }

  // ---- 4.2 no expression may ride in on a string field -------------------
  const stringFields: Array<{ path: string; value: string }> = [
    ...spec.measures.map((v, i) => ({ path: at(`measures.${i}`), value: v })),
    ...spec.groupBy.map((v, i) => ({ path: at(`groupBy.${i}`), value: v })),
    ...spec.filters.map((f, i) => ({ path: at(`filters.${i}.field`), value: f.field })),
    ...spec.filters.flatMap((f, i) =>
      (Array.isArray(f.value) ? f.value : [f.value])
        .filter((v): v is string => typeof v === "string")
        .map((v, j) => ({ path: at(`filters.${i}.value.${j}`), value: v })),
    ),
  ];

  for (const field of stringFields) {
    if (looksLikeExpression(field.value)) {
      errors.push({
        rule: "4.2-expression-in-spec",
        path: at(field.path),
        message: `"${field.value}" looks like a calculation. The spec may only reference model objects; it may not define logic.`,
      });
    }
  }

  // ---- 4.3 chart type has to match the shape of the data ----------------
  if (spec.chart === "line") {
    // The first grouping is the x axis; a second, if present, becomes one line
    // per value. "Sales by month for each continent" is an ordinary chart, and
    // forbidding it would be a limit of this rule rather than of the drawing.
    if (spec.groupBy.length === 0) {
      errors.push({
        rule: "4.3-chart-shape",
        path: at("groupBy"),
        message: "A line chart needs a grouping to act as the x axis.",
      });
    } else {
      const axis = findDimension(catalog, spec.groupBy[0]!);
      if (axis && !axis.orderable) {
        // Order matters: the *first* grouping is the axis. A second orderable
        // one being present does not save it — the chart would still be drawn
        // across something with no order.
        const orderableElsewhere = spec.groupBy.slice(1).some((id) => findDimension(catalog, id)?.orderable);
        errors.push({
          rule: "4.3-chart-shape",
          path: at("groupBy.0"),
          message: orderableElsewhere
            ? `A line chart is drawn across its first grouping, and "${axis.id}" has no meaningful order. Put the orderable dimension first; the other becomes one line per value.`
            : `"${axis.id}" has no meaningful order, so it cannot be a line chart x axis. Use a bar chart, or group by a time dimension.`,
        });
      }
    }
  }

  if (spec.chart === "donut") {
    if (spec.groupBy.length !== 1 || spec.measures.length !== 1) {
      errors.push({
        rule: "4.3-chart-shape",
        path: at("chart"),
        message: `A donut shows one measure split by one dimension; this has ${spec.measures.length} measure(s) and ${spec.groupBy.length} grouping(s).`,
      });
    }
    // Parts of a whole only read as parts of a whole when there are few parts.
    if (spec.limit != null && spec.limit > 8) {
      errors.push({
        rule: "4.3-chart-shape",
        path: at("limit"),
        message: `A donut with ${spec.limit} slices is unreadable. Cap it at 8, or use a bar chart.`,
      });
    }
  }

  // A chart grouping by a high-cardinality dimension needs an explicit cap.
  // `sampleValuesComplete` is the signal we already have: a dimension whose
  // values could not be enumerated has more than we sample, which is far more
  // bars than anyone can read. Without a limit the result is a thousand bars,
  // truncated, and unreadable — and it renders without complaint.
  if (spec.chart !== "table" && spec.limit == null) {
    const wide = spec.groupBy
      .map((id) => findDimension(catalog, id))
      // Orderable dimensions are exempt. A line across thirty months is meant to
      // have thirty points, and a top-N over it would take the largest months
      // rather than the latest — a different question, silently answered. Bound
      // a time axis with a date filter, not a limit.
      .filter((d) => d && !d.sampleValuesComplete && d.dataType === "string" && !d.orderable);

    if (wide.length > 0) {
      errors.push({
        rule: "4.3-chart-shape",
        path: at("limit"),
        message:
          `${wide.map((d) => d!.id).join(", ")} has more distinct values than can be charted, and no limit is set. ` +
          `Add a limit to make this a top-N, or use a table.`,
      });
    }
  }

  if (spec.chart === "bar" && spec.groupBy.length === 0) {
    errors.push({
      rule: "4.3-chart-shape",
      path: at("groupBy"),
      message: "A bar chart needs at least one grouping. With no grouping the result is a single number — use a table.",
    });
  }

  // Measures sharing one axis must share a scale. A margin of 0.41 plotted
  // against sales of 23,000,000 is not small — it is invisible, and the chart
  // silently shows half of what its legend claims. Nothing errors; it just looks
  // finished.
  if (spec.chart !== "table" && spec.measures.length > 1) {
    const kinds = spec.measures.map((id) => findMeasure(catalog, id)?.kind).filter(Boolean) as string[];
    const distinct = [...new Set(kinds)];
    if (distinct.length > 1) {
      const described = spec.measures
        .map((id) => `${id} (${findMeasure(catalog, id)?.kind})`)
        .join(", ");
      errors.push({
        rule: "4.3-axis-scale",
        path: at("measures"),
        message:
          `${described} cannot share one axis — the smaller scale disappears entirely rather than looking small. ` +
          `Split them into two charts, or use a table.`,
      });
    }
  }

  if (spec.chart !== "table" && spec.groupBy.length === 2 && spec.measures.length > 1) {
    errors.push({
      rule: "4.3-chart-shape",
      path: at("measures"),
      message: "Two groupings plus multiple measures cannot be drawn on one chart. Use a table, or drop to one measure.",
    });
  }

  // ---- 4.4 filter values must be type-compatible ------------------------
  spec.filters.forEach((f, i) => {
    const dim = findDimension(catalog, f.field);
    if (!dim) return;

    const values = Array.isArray(f.value) ? f.value : [f.value];

    if (values.length === 0) {
      errors.push({ rule: "4.4-filter-type", path: at(`filters.${i}.value`), message: "Filter has no value." });
      return;
    }

    if ((f.op === "gte" || f.op === "lte") && values.length !== 1) {
      errors.push({
        rule: "4.4-filter-type",
        path: at(`filters.${i}.value`),
        message: `Operator "${f.op}" takes exactly one value, got ${values.length}.`,
      });
    }

    if (f.op === "eq" && Array.isArray(f.value) && f.value.length > 1) {
      errors.push({
        rule: "4.4-filter-type",
        path: at(`filters.${i}.op`),
        message: 'Operator "eq" takes a single value. Use "in" for a list.',
      });
    }

    for (const [j, value] of values.entries()) {
      const path = `filters.${i}.value${Array.isArray(f.value) ? `.${j}` : ""}`;

      if (dim.dataType === "number" && typeof value !== "number" && Number.isNaN(Number(value))) {
        errors.push({ rule: "4.4-filter-type", path, message: `"${dim.id}" is numeric; "${String(value)}" is not a number.` });
        continue;
      }
      if (dim.dataType === "date" && !/^\d{4}-\d{2}-\d{2}/.test(String(value))) {
        errors.push({ rule: "4.4-filter-type", path, message: `"${dim.id}" is a date; "${String(value)}" is not an ISO date (yyyy-mm-dd).` });
        continue;
      }
      if (dim.dataType === "boolean" && typeof value !== "boolean") {
        errors.push({ rule: "4.4-filter-type", path, message: `"${dim.id}" is boolean; "${String(value)}" is not.` });
        continue;
      }
      // A value outside the known list is only a failure when the list is the
      // whole domain. For a sampled list it proves nothing: the value may be
      // real and simply beyond the sample. An empty result is the honest
      // outcome there, and the report explains it.
      if (
        dim.dataType === "string" &&
        (f.op === "eq" || f.op === "in") &&
        dim.sampleValues.length > 0 &&
        dim.sampleValuesComplete
      ) {
        const known = dim.sampleValues.map((v) => v.toLowerCase());
        if (!known.includes(String(value).toLowerCase())) {
          errors.push({
            rule: "4.4-filter-type",
            path: at(path),
            message: `${dim.id} contains only ${dim.sampleValues.join(", ")}; "${String(value)}" is not one of them.`,
          });
        }
      }
    }
  });

  // ---- 4.5 remaining structural rules -----------------------------------
  if (spec.sort) {
    const isMeasure = spec.measures.includes(spec.sort.by);
    const isGroup = spec.groupBy.includes(spec.sort.by);
    if (!isMeasure && !isGroup) {
      errors.push({
        rule: "4.5-sort-target",
        path: at("sort.by"),
        message: `Cannot sort by "${spec.sort.by}" — it is neither a measure nor a grouping in this spec.`,
      });
    }
  }

  if (new Set(spec.groupBy).size !== spec.groupBy.length) {
    errors.push({ rule: "4.5-shape", path: at("groupBy"), message: "The same dimension appears twice in groupBy." });
  }
  if (new Set(spec.measures).size !== spec.measures.length) {
    errors.push({ rule: "4.5-shape", path: at("measures"), message: "The same measure appears twice." });
  }
  // An upper bound on `limit` is already in the schema. A data source with a
  // tighter cap enforces its own, and says so when it truncates.

  return errors;
}

export function formatErrors(errors: ValidationError[]): string {
  return errors.map((e) => `  [${e.rule}] ${e.path}: ${e.message}`).join("\n");
}
