import { z } from "zod";

/**
 * Report spec v0.1 — checklist 3.1.
 *
 * Deliberately tiny. Two additions beyond the checklist's sketch, both required
 * by Phase 5.3 (row limits) and by ranking questions ("top 5 ..."):
 *   - `sort`  optional ordering
 *   - `limit` optional row cap
 * Everything else is exactly the shape in the checklist.
 *
 * Hard rule: no field anywhere accepts a free-text expression. Every id must
 * resolve against the catalog. This is what stops the model authoring DAX.
 */

export const FilterOpSchema = z.enum(["eq", "in", "gte", "lte"]);

export const FilterSchema = z.object({
  field: z.string(),
  op: FilterOpSchema,
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.union([z.string(), z.number()])),
  ]),
});

export const SortSchema = z.object({
  /** A measure id or a dimension id already present in the spec. */
  by: z.string(),
  direction: z.enum(["asc", "desc"]),
});

export const ReportSpecSchema = z
  .object({
    specVersion: z.literal("0.1"),
    chart: z.enum(["line", "bar", "table"]),
    measures: z.array(z.string()).min(1).max(4),
    groupBy: z.array(z.string()).max(2),
    filters: z.array(FilterSchema).max(6).default([]),
    sort: SortSchema.nullish(),
    limit: z.number().int().positive().max(10_000).nullish(),
    sourceQuestion: z.string().min(1),
  })
  .strict();

export const RefusalSchema = z
  .object({
    /** Machine-readable so Phase 6 can score refusals without reading prose. */
    reason: z.enum([
      "measure_not_in_model",
      "dimension_not_in_model",
      "requires_new_calculation",
      "not_a_data_question",
      "too_ambiguous",
    ]),
    message: z.string().min(1),
    /** What the user asked for that does not exist. */
    missing: z.array(z.string()).default([]),
  })
  .strict();

export type ReportSpec = z.infer<typeof ReportSpecSchema>;
export type Refusal = z.infer<typeof RefusalSchema>;
export type Filter = z.infer<typeof FilterSchema>;
export type FilterOp = z.infer<typeof FilterOpSchema>;

export type GenerationResult =
  | { status: "spec"; spec: ReportSpec; raw: unknown }
  | { status: "refusal"; refusal: Refusal; raw: unknown };
