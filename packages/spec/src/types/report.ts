import { z } from "zod";
import { FilterSchema, SortSchema } from "./spec.js";

/**
 * Report spec v0.2 — several views on one page.
 *
 * v0.1 answered one question with one chart, which was the right thing to prove
 * first and is not the thing anyone actually wants. A report is a set of blocks
 * that share a subject: a row of headline numbers, a breakdown, a ranking, a
 * detail table. What makes it a report rather than four unrelated charts is that
 * they share a filter context.
 *
 * Inheritance is the whole design:
 *   - report-level `filters` apply to every block
 *   - a block's own `filters` are added on top, never replacing them
 * So "sales in Europe" is stated once and every block obeys it. A block cannot
 * widen the report's scope, only narrow it — which means the page's stated scope
 * is always true of everything on it.
 *
 * Still no free-text expression anywhere. Blocks reference catalog ids exactly
 * as v0.1 did, and every v0.1 validation rule runs per block.
 */

export const BlockWidthSchema = z.enum(["full", "half", "third"]);

const BlockBase = {
  /**
   * A short human title. Descriptive text, never a calculation — and the
   * renderer always prints the measures used underneath it, so a title cannot
   * quietly misdescribe what is on screen.
   */
  title: z.string().min(1).max(120),
  filters: z.array(FilterSchema).max(4).default([]),
  width: BlockWidthSchema.default("full"),
};

export const KpiBlockSchema = z
  .object({
    ...BlockBase,
    type: z.literal("kpi"),
    /** One tile per measure. No grouping — a KPI is a single number. */
    measures: z.array(z.string()).min(1).max(4),
  })
  .strict();

export const ChartBlockSchema = z
  .object({
    ...BlockBase,
    type: z.literal("chart"),
    chart: z.enum(["bar", "line", "donut"]),
    measures: z.array(z.string()).min(1).max(3),
    groupBy: z.array(z.string()).min(1).max(2),
    sort: SortSchema.nullish(),
    limit: z.number().int().positive().max(10_000).nullish(),
  })
  .strict();

export const TableBlockSchema = z
  .object({
    ...BlockBase,
    type: z.literal("table"),
    measures: z.array(z.string()).min(1).max(6),
    groupBy: z.array(z.string()).max(3),
    sort: SortSchema.nullish(),
    limit: z.number().int().positive().max(10_000).nullish(),
  })
  .strict();

export const BlockSchema = z.discriminatedUnion("type", [KpiBlockSchema, ChartBlockSchema, TableBlockSchema]);

/**
 * A dimension whose value the *reader* chooses, rather than the author.
 *
 * It is a report-level filter with the value left open: same inheritance, same
 * cascade into every block, decided at view time instead of generation time.
 * Only the field is declared here — the values come from the catalog, so the
 * model never gets to enumerate a list it might get wrong.
 */
export const ParameterSchema = z
  .object({
    field: z.string(),
    /** Shown next to the control. */
    label: z.string().min(1).max(60),
  })
  .strict();

export const ReportDocSchema = z
  .object({
    specVersion: z.literal("0.2"),
    title: z.string().min(1).max(160),
    /** One sentence on what the page is for. Rendered under the title. */
    subtitle: z.string().max(300).nullish(),
    /** Inherited by every block. State the scope once. */
    filters: z.array(FilterSchema).max(6).default([]),
    /**
     * At most one, deliberately. Every extra parameter multiplies the number of
     * result sets the page has to carry, and one already demonstrates the idea.
     */
    parameter: ParameterSchema.nullish(),
    blocks: z.array(BlockSchema).min(1).max(8),
    sourceQuestion: z.string().min(1),
  })
  .strict();

export type Parameter = z.infer<typeof ParameterSchema>;
export type BlockWidth = z.infer<typeof BlockWidthSchema>;
export type KpiBlock = z.infer<typeof KpiBlockSchema>;
export type ChartBlock = z.infer<typeof ChartBlockSchema>;
export type TableBlock = z.infer<typeof TableBlockSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type ReportDoc = z.infer<typeof ReportDocSchema>;

/** Every measure a block reads, whatever its type. */
export function blockMeasures(block: Block): string[] {
  return block.measures;
}

/** Every dimension a block groups by. KPI blocks group by nothing. */
export function blockGroupBy(block: Block): string[] {
  return block.type === "kpi" ? [] : block.groupBy;
}
