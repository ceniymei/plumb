import type { Catalog } from "@ceniy/plumb-spec";
import { findDimension } from "@ceniy/plumb-spec";
/** Everything the chart builder needs, from a v0.1 spec or a v0.2 block alike. */
export interface Chartable {
  chart: "line" | "bar" | "donut" | "table";
  measures: string[];
  groupBy: string[];
}
import type { ResultRow } from "@ceniy/plumb-spec";
import { d3Format, measureKind } from "./format.js";

/**
 * Spec + rows -> Vega-Lite.
 *
 * The language model never touches this. It produces a spec; this function is
 * ordinary code that turns a validated spec into a chart definition, which is
 * why the render path cannot be talked into emitting markup or expressions.
 */

const PALETTE = ["#2f5d8a", "#c8452d", "#3f8f6b", "#b3862c", "#6b5b95", "#a0522d"];

export function toVegaLite(
  spec: Chartable,
  rows: ResultRow[],
  catalog: Catalog,
  opts: { width?: number; height?: number } = {},
): Record<string, unknown> {
  const width = opts.width ?? 720;
  const height = opts.height ?? 340;

  if (spec.chart === "donut") return toDonut(spec, rows, catalog, width, height);

  const xId = spec.groupBy[0];
  const seriesId = spec.groupBy[1];
  const measureId = spec.measures[0]!;

  const xDim = xId ? findDimension(catalog, xId) : undefined;
  const seriesDim = seriesId ? findDimension(catalog, seriesId) : undefined;
  const kind = measureKind(catalog, measureId);

  // Two groupings become a series; several measures become a folded series.
  const multiMeasure = spec.measures.length > 1 && !seriesId;

  const data = multiMeasure
    ? rows.flatMap((row) =>
        spec.measures.map((m) => ({
          __x: xId ? row[xId] : "Total",
          __series: m,
          __value: row[m],
        })),
      )
    : rows.map((row) => ({
        __x: xId ? row[xId] : "Total",
        __series: seriesId ? row[seriesId] : measureId,
        __value: row[measureId],
      }));

  const xType = xDim?.dataType === "date" ? "temporal" : xDim?.orderable ? "ordinal" : "nominal";
  const hasSeries = Boolean(seriesId) || multiMeasure;

  const valueAxisTitle = multiMeasure ? "Value" : measureId;
  const seriesTitle = seriesDim?.name ?? seriesId ?? "Measure";

  const encoding: Record<string, unknown> = {
    x: {
      field: "__x",
      type: spec.chart === "bar" ? "nominal" : xType,
      title: xDim?.name ?? xId ?? "",
      axis: { labelAngle: spec.chart === "bar" ? -35 : 0, labelLimit: 160 },
      ...(spec.chart === "bar" ? { sort: null } : {}),
    },
    y: {
      field: "__value",
      type: "quantitative",
      title: valueAxisTitle,
      axis: { format: d3Format(multiMeasure ? "number" : kind) },
    },
    tooltip: [
      { field: "__x", type: "nominal", title: xDim?.name ?? "Group" },
      ...(hasSeries ? [{ field: "__series", type: "nominal", title: seriesTitle }] : []),
      { field: "__value", type: "quantitative", title: valueAxisTitle, format: d3Format(multiMeasure ? "number" : kind) },
    ],
  };

  if (hasSeries) {
    encoding["color"] = {
      field: "__series",
      type: "nominal",
      title: seriesTitle,
      scale: { range: PALETTE },
    };
    if (spec.chart === "bar") encoding["xOffset"] = { field: "__series", type: "nominal" };
  }

  return {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    width,
    height,
    background: "transparent",
    data: { values: data },
    mark:
      spec.chart === "line"
        ? { type: "line", point: true, strokeWidth: 2, color: PALETTE[0] }
        : { type: "bar", color: PALETTE[0], cornerRadiusEnd: 2 },
    encoding,
    config: {
      axis: { labelColor: "#4a4a4a", titleColor: "#2b2b2b", gridColor: "#e6e6e6", domainColor: "#c9c9c9" },
      legend: { labelColor: "#4a4a4a", titleColor: "#2b2b2b" },
      view: { stroke: null },
      font: "-apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
    },
  };
}

/**
 * A donut answers "what share of the whole", which is a different question from
 * "how do these compare" — so it gets its own encoding rather than a mark swap.
 */
function toDonut(
  spec: Chartable,
  rows: ResultRow[],
  catalog: Catalog,
  width: number,
  height: number,
): Record<string, unknown> {
  const groupId = spec.groupBy[0]!;
  const measureId = spec.measures[0]!;
  const dim = findDimension(catalog, groupId);
  const kind = measureKind(catalog, measureId);

  return {
    $schema: "https://vega.github.io/schema/vega-lite/v5.json",
    width,
    height,
    background: "transparent",
    data: { values: rows.map((row) => ({ __x: row[groupId], __value: row[measureId] })) },
    mark: { type: "arc", innerRadius: Math.round(Math.min(width, height) * 0.22), stroke: "#ffffff", strokeWidth: 1 },
    encoding: {
      theta: { field: "__value", type: "quantitative", stack: true },
      color: {
        field: "__x",
        type: "nominal",
        title: dim?.name ?? groupId,
        scale: { range: PALETTE },
        legend: { orient: "right" },
      },
      tooltip: [
        { field: "__x", type: "nominal", title: dim?.name ?? groupId },
        { field: "__value", type: "quantitative", title: measureId, format: d3Format(kind) },
      ],
    },
    config: {
      legend: { labelColor: "#4a4a4a", titleColor: "#2b2b2b" },
      view: { stroke: null },
      font: "-apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif",
    },
  };
}
