import type { Catalog, MeasureKind } from "@ceniy/plumb-spec";
import { findMeasure } from "@ceniy/plumb-spec";

/** d3-format specifiers, which is what Vega-Lite speaks. */
export function d3Format(kind: MeasureKind): string {
  switch (kind) {
    case "currency":
      return "$,.0f";
    case "percent":
      return ".1%";
    case "integer":
      return ",d";
    default:
      return ",.2f";
  }
}

export function measureKind(catalog: Catalog, id: string): MeasureKind {
  return findMeasure(catalog, id)?.kind ?? "number";
}

const FORMATTERS: Record<MeasureKind, Intl.NumberFormat> = {
  currency: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }),
  percent: new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }),
  integer: new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }),
  number: new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }),
};

export function formatCell(value: unknown, kind: MeasureKind | null): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number" && kind) return FORMATTERS[kind].format(value);
  if (typeof value === "number") return FORMATTERS.number.format(value);
  return String(value);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
