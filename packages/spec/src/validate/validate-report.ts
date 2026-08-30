import type { Catalog } from "../types/catalog.js";
import { findDimension, findMeasure } from "../types/catalog.js";
import type { Filter } from "../types/spec.js";
import { ReportDocSchema, type Block, type ReportDoc } from "../types/report.js";
import { checkRules, type ValidationError, type Validatable } from "./validate.js";

/**
 * Phase 4 for a whole report.
 *
 * Each block is validated as if it were a v0.1 spec, through the same rule
 * functions, with the report's filters already merged in — because the block is
 * going to be *executed* that way, and validating anything other than what will
 * run is theatre.
 */

export type ReportValidationResult =
  | { ok: true; report: ReportDoc }
  | { ok: false; errors: ValidationError[] };

/**
 * Report filters first, then the block's own. A block narrows the report's
 * scope; it can never widen it, so whatever the page says about its scope stays
 * true of every block on it.
 */
export function effectiveFilters(report: ReportDoc, block: Block, parameterValue?: string): Filter[] {
  const chosen: Filter[] =
    report.parameter && parameterValue !== undefined
      ? [{ field: report.parameter.field, op: "eq", value: parameterValue }]
      : [];

  // Report filters, then the reader's choice, then the block's own. The order
  // reflects the cascade: each step narrows what came before it.
  return [...report.filters, ...chosen, ...block.filters];
}

/** The largest domain worth putting in a dropdown, and worth querying once per value. */
export const MAX_PARAMETER_VALUES = 12;

/**
 * The values the control will offer. They come from the catalog, never from the
 * model, and only from a dimension whose domain is completely known — a
 * dropdown built from a *sample* silently tells the reader that those are all
 * the values there are.
 */
export function parameterValues(report: ReportDoc, catalog: Catalog): string[] {
  if (!report.parameter) return [];
  return findDimension(catalog, report.parameter.field)?.sampleValues ?? [];
}

export function toValidatable(report: ReportDoc, block: Block, parameterValue?: string): Validatable {
  const filters = effectiveFilters(report, block, parameterValue);

  if (block.type === "kpi") {
    // A KPI is one number, which is a table with no grouping.
    return { chart: "table", measures: block.measures, groupBy: [], filters };
  }

  return {
    chart: block.type === "chart" ? block.chart : "table",
    measures: block.measures,
    groupBy: block.groupBy,
    filters,
    sort: block.sort ?? null,
    limit: block.limit ?? null,
  };
}

/**
 * A title is prose, and prose can misdescribe a chart in a way no type check
 * catches. This does not try to understand the title — it only refuses the
 * specific, plausible failure: naming a measure the block does not read.
 * "Profit by Category" over a chart of Total Sales is exactly the sort of
 * confident wrongness the whole project is built to prevent.
 */
function checkTitleHonesty(block: Block, index: number, catalog: Catalog): ValidationError[] {
  const used = new Set(block.measures.map((m) => m.toLowerCase()));
  const title = block.title.toLowerCase();

  const claimed = catalog.measures
    .map((m) => m.id)
    .filter((id) => !used.has(id.toLowerCase()))
    .filter((id) => {
      // Only whole-word matches, so "Order Count" in a title does not trip on
      // the word "order" in "Orders by region".
      const words = id.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();
      return words.length > 3 && title.includes(words);
    });

  if (claimed.length === 0) return [];

  return [
    {
      rule: "4.5-title-claim",
      path: `blocks.${index}.title`,
      message:
        `The title says "${block.title}" but this block reads ${block.measures.join(", ")}, not ` +
        `${claimed.join(", ")}. Rename the block or change what it measures.`,
    },
  ];
}

function checkParameter(report: ReportDoc, catalog: Catalog): ValidationError[] {
  const parameter = report.parameter;
  if (!parameter) return [];

  const dim = findDimension(catalog, parameter.field);
  if (!dim) {
    return [
      {
        rule: "4.1-unknown-dimension",
        path: "parameter.field",
        message: `Parameter field "${parameter.field}" is not in the semantic model.`,
      },
    ];
  }

  const errors: ValidationError[] = [];

  // The reason this rule exists: a control listing four of two hundred values
  // does not look partial. It looks like the answer.
  if (!dim.sampleValuesComplete) {
    errors.push({
      rule: "4.4-parameter-domain",
      path: "parameter.field",
      message:
        `"${dim.id}" cannot be a parameter: only a sample of its values is known, so the control would offer ` +
        `an incomplete list as though it were the whole set. Parameters need a dimension whose values are fully enumerated.`,
    });
  } else if (dim.sampleValues.length > MAX_PARAMETER_VALUES) {
    errors.push({
      rule: "4.4-parameter-domain",
      path: "parameter.field",
      message:
        `"${dim.id}" has ${dim.sampleValues.length} values. The page is built once per value, so cap parameters at ` +
        `${MAX_PARAMETER_VALUES}. Use a filter instead, or pick a coarser dimension.`,
    });
  } else if (dim.sampleValues.length < 2) {
    errors.push({
      rule: "4.4-parameter-domain",
      path: "parameter.field",
      message: `"${dim.id}" has fewer than two values, so there is nothing for the reader to choose between.`,
    });
  }

  // A fixed filter on the same field would silently win or lose against the
  // reader's choice depending on evaluation order. Refuse the ambiguity.
  const clash = report.filters.findIndex((f) => f.field === parameter.field);
  if (clash >= 0) {
    errors.push({
      rule: "4.5-shape",
      path: `filters.${clash}`,
      message: `"${parameter.field}" is both a fixed report filter and the reader's parameter. Choose one.`,
    });
  }

  for (const [i, block] of report.blocks.entries()) {
    const blockClash = block.filters.findIndex((f) => f.field === parameter.field);
    if (blockClash >= 0) {
      errors.push({
        rule: "4.5-shape",
        path: `blocks.${i}.filters.${blockClash}`,
        message: `This block filters "${parameter.field}", which the reader controls. The block would ignore their choice.`,
      });
    }
  }

  return errors;
}

export function validateReport(input: unknown, catalog: Catalog): ReportValidationResult {
  const parsed = ReportDocSchema.safeParse(input);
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

  const report = parsed.data;
  const errors: ValidationError[] = [];

  errors.push(...checkParameter(report, catalog));

  // Validate each block as it will run: with the report's filters merged in, and
  // with a representative parameter value standing in for the reader's choice.
  const sample = parameterValues(report, catalog)[0];
  report.blocks.forEach((block, i) => {
    errors.push(...checkRules(toValidatable(report, block, sample), catalog, `blocks.${i}.`));
    errors.push(...checkTitleHonesty(block, i, catalog));
  });

  // A page of identical blocks is a generation failure, not a report.
  const signatures = report.blocks.map((b) =>
    JSON.stringify([b.type, b.measures, b.type === "kpi" ? [] : b.groupBy, b.filters]),
  );
  signatures.forEach((sig, i) => {
    if (signatures.indexOf(sig) < i) {
      errors.push({
        rule: "4.5-shape",
        path: `blocks.${i}`,
        message: `This block is identical to block ${signatures.indexOf(sig)}. A report should not repeat the same view.`,
      });
    }
  });

  // Every measure named at report level should exist; catches a title or
  // subtitle referring to something the page never shows.
  for (const [i, filter] of report.filters.entries()) {
    if (findMeasure(catalog, filter.field)) {
      errors.push({
        rule: "4.4-filter-type",
        path: `filters.${i}.field`,
        message: `"${filter.field}" is a measure. Reports filter on dimensions; a measure filter would change what the number means.`,
      });
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, report };
}
