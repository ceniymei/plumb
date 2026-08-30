import { finish } from "@ceniy/plumb-spec";
import type {
  Catalog,
  CatalogDimension,
  CatalogMeasure,
  CatalogRelationship,
  DimensionType,
  MeasureKind,
} from "@ceniy/plumb-spec";
import type { DaxRow } from "./rest.js";
import type { TmdlModel } from "./metadata/tmdl.js";

/** INFO function results come back with column keys like `[Name]` or `Table[Name]`. */
function pick(row: DaxRow, ...names: string[]): string | null {
  for (const name of names) {
    for (const key of Object.keys(row)) {
      const bare = key.replace(/^.*\[/, "").replace(/\]$/, "");
      if (bare.toLowerCase() === name.toLowerCase()) {
        const v = row[key];
        return v === null || v === undefined ? null : String(v);
      }
    }
  }
  return null;
}

function truthy(v: string | null): boolean {
  return v !== null && ["true", "1", "yes"].includes(v.toLowerCase());
}

function measureKind(formatString: string | null, dataType?: string | null): MeasureKind {
  if (!formatString) {
    // INFO.VIEW.MEASURES() exposes a DataType even when it leaves FormatString
    // empty, which is enough to tell a count from a value but never enough to
    // tell a percentage from a ratio.
    const t = (dataType ?? "").toLowerCase();
    if (t.includes("int") || t.includes("whole")) return "integer";
    return "number";
  }
  if (formatString.includes("%")) return "percent";
  if (/[$€£¥]|\\\$/.test(formatString)) return "currency";
  if (/^#,#?0$|^0$/.test(formatString.trim())) return "integer";
  return "number";
}

function dimensionType(raw: string | null): DimensionType {
  const t = (raw ?? "").toLowerCase();
  // INFO.VIEW.COLUMNS reports "DateTime"; TMDL reports "dateTime".
  if (t.includes("date") || t.includes("time")) return "date";
  if (t.includes("bool")) return "boolean";
  if (["int64", "int", "double", "decimal", "currency", "number", "wholenumber"].some((x) => t.includes(x))) return "number";
  return "string";
}

/**
 * Columns that exist for the model's plumbing rather than for a person to group
 * by. A real semantic model is mostly these, and leaving them in bloats the
 * prompt and gives the model dozens of near-identical wrong answers to choose
 * between.
 */
const PLUMBING_COLUMN = /^rownumber|(key|guid|uuid)$|^(sha|md5)/i;

function isGroupable(args: { column: string; dataType: DimensionType; summarizeBy: string | null }): boolean {
  if (PLUMBING_COLUMN.test(args.column)) return false;
  // A numeric column the model aggregates by default is an implicit measure, not
  // a grouping. Explicit measures are the only quantities we expose.
  if (args.dataType === "number" && args.summarizeBy !== null && args.summarizeBy.toLowerCase() !== "none") return false;
  return true;
}

const TIME_TABLE = /\b(date|calendar|time|period)\b/i;
const TIME_COLUMN = /\b(year|quarter|month|week|day|date|period)\b/i;
const ORDERED_NAME = /\b(year|quarter|month|week|day|date|period|rank|order|index|number|no|id)\b/i;

/**
 * Word boundaries do not fire either side of an underscore, so `\bcalendar\b`
 * misses `adventureworks_calendar` — and lakehouse tables are named that way
 * almost without exception. Split the identifier into words first.
 */
function words(identifier: string): string {
  return identifier
    .replace(/[_\-.]+/g, " ")
    // Also split camelCase, so OrderDate contributes "Date".
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

function isTimeColumn(table: string, column: string, type: DimensionType): boolean {
  if (type === "date") return true;
  return TIME_TABLE.test(words(table)) && TIME_COLUMN.test(words(column));
}

function isOrderable(type: DimensionType, column: string, sortByColumn: string | null): boolean {
  if (type === "date" || type === "number") return true;
  if (sortByColumn) return true;
  return ORDERED_NAME.test(words(column));
}

function makeDimension(args: {
  table: string;
  column: string;
  description: string | null;
  rawType: string | null;
  sortByColumn: string | null;
  stableId?: string | null;
}): CatalogDimension {
  const dataType = dimensionType(args.rawType);
  return {
    id: `${args.table}.${args.column}`,
    stableId: args.stableId ?? null,
    table: args.table,
    column: args.column,
    name: args.column,
    description: args.description,
    dataType,
    orderable: isOrderable(dataType, args.column, args.sortByColumn),
    sortByColumn: args.sortByColumn,
    isTime: isTimeColumn(args.table, args.column, dataType),
    sampleValues: [],
    sampleValuesComplete: false,
  };
}

export function catalogFromTmdl(
  model: TmdlModel,
  meta: { modelId: string; modelName: string; retrievedAs: Catalog["retrievedAs"] },
): Catalog {
  const measures: CatalogMeasure[] = model.measures
    .filter((m) => !m.isHidden)
    .map((m) => ({
      id: m.name,
      name: m.name,
      description: m.description,
      table: m.table,
      kind: measureKind(m.formatString),
      formatString: m.formatString,
      stableId: m.lineageTag,
    }));

  const dimensions: CatalogDimension[] = model.columns
    .filter((c) => !c.isHidden)
    .filter((c) => isGroupable({ column: c.name, dataType: dimensionType(c.dataType), summarizeBy: c.summarizeBy }))
    .map((c) =>
      makeDimension({
        table: c.table,
        column: c.name,
        description: c.description,
        rawType: c.dataType,
        sortByColumn: c.sortByColumn,
        stableId: c.lineageTag,
      }),
    );

  return finish({ ...meta, source: "fabric-tmdl", measures, dimensions });
}

export function catalogFromInfoDax(
  measureRows: DaxRow[],
  columnRows: DaxRow[],
  meta: {
    modelId: string;
    modelName: string;
    retrievedAs: Catalog["retrievedAs"];
    relationships?: CatalogRelationship[];
    relationshipsKnown?: boolean;
  },
): Catalog {
  const measures: CatalogMeasure[] = measureRows
    .filter((r) => !truthy(pick(r, "IsHidden", "Hidden")))
    .map((r) => {
      const name = pick(r, "Name", "MeasureName") ?? "";
      const formatString = pick(r, "FormatString", "FormatStringDefinition") || null;
      return {
        id: name,
        name,
        description: pick(r, "Description"),
        table: pick(r, "Table", "TableName") ?? "",
        kind: measureKind(formatString, pick(r, "DataType")),
        formatString,
        stableId: pick(r, "LineageTag") || null,
      };
    })
    .filter((m) => m.id !== "");

  const dimensions: CatalogDimension[] = columnRows
    .filter((r) => !truthy(pick(r, "IsHidden", "Hidden")))
    // INFO.VIEW.COLUMNS() reports SummarizeBy, which is how the model itself
    // distinguishes a thing you group by from a thing you add up. Grouping by
    // OrderQuantity is meaningless, and offering it just gives the language
    // model more wrong answers to choose between.
    .filter((r) =>
      isGroupable({
        column: pick(r, "Name", "ColumnName") ?? "",
        dataType: dimensionType(pick(r, "DataType", "ExplicitDataType", "Type")),
        summarizeBy: pick(r, "SummarizeBy"),
      }),
    )
    .map((r) =>
      makeDimension({
        table: pick(r, "Table", "TableName") ?? "",
        column: pick(r, "Name", "ColumnName") ?? "",
        description: pick(r, "Description"),
        rawType: pick(r, "DataType", "ExplicitDataType", "Type"),
        sortByColumn: pick(r, "SortByColumn"),
        stableId: pick(r, "LineageTag") || null,
      }),
    )
    .filter((d) => d.table !== "" && d.column !== "");

  return finish({ ...meta, source: "info-dax", measures, dimensions });
}

export function relationshipsFromInfoDax(rows: DaxRow[]): CatalogRelationship[] {
  return rows
    .map((r) => ({
      fromTable: pick(r, "FromTable", "FromTableName") ?? "",
      fromColumn: pick(r, "FromColumn", "FromColumnName") ?? "",
      toTable: pick(r, "ToTable", "ToTableName") ?? "",
      toColumn: pick(r, "ToColumn", "ToColumnName") ?? "",
      isActive: (pick(r, "IsActive", "Active") ?? "true").toLowerCase() !== "false",
    }))
    .filter((r) => r.fromTable !== "" && r.toTable !== "");
}

/**
 * Fills in what the DAX metadata path cannot see.
 *
 * `INFO.VIEW.MEASURES()` returns a FormatString column and leaves it empty, so
 * a currency measure and a ratio are indistinguishable on that path — both
 * render as bare numbers, and a margin of 0.411 is shown as "0.41" rather than
 * "41.1%". TMDL has the format strings, so when a Fabric-scoped token happens to
 * be available, merge them in. When it is not, say so rather than guessing from
 * the measure's name.
 */
export function enrichFromTmdl(catalog: Catalog, model: TmdlModel): Catalog {
  const byName = new Map(model.measures.map((m) => [m.name, m]));

  const measures = catalog.measures.map((measure) => {
    const source = byName.get(measure.id);
    if (!source) return measure;
    if (!source.formatString && !source.lineageTag) return measure;
    return {
      ...measure,
      formatString: source.formatString,
      kind: measureKind(source.formatString),
      description: measure.description ?? source.description,
      stableId: measure.stableId ?? source.lineageTag,
    };
  });

  return { ...catalog, measures, warnings: formatWarnings(catalog.warnings, measures) };
}

/** Re-runs only the formatting check, so the warning disappears once it is fixed. */
function formatWarnings(existing: string[], measures: CatalogMeasure[]): string[] {
  const kept = existing.filter((w) => !w.startsWith("FORMAT:"));
  const unformatted = measures.filter((m) => !m.formatString);
  if (unformatted.length > 0) {
    kept.push(
      `FORMAT: ${unformatted.length}/${measures.length} measures have no known format string ` +
        `(${unformatted.slice(0, 6).map((m) => m.id).join(", ")}). Percentages will render as raw ratios and ` +
        `currency without a symbol. INFO.VIEW.MEASURES() does not expose format strings; run ` +
        `\`npm run catalog -- --elevated\` to read them from the model definition instead.`,
    );
  }
  return kept;
}

export function noteMissingFormats(catalog: Catalog): Catalog {
  return { ...catalog, warnings: formatWarnings(catalog.warnings, catalog.measures) };
}
