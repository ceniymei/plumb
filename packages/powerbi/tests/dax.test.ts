import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { compile, toDax } from "@ceniy/plumb-powerbi";
import { toPlan } from "@ceniy/plumb-spec";
import { ReportSpecSchema } from "@ceniy/plumb-spec";
import { daxString, daxColumn, daxTable, daxNumber } from "@ceniy/plumb-powerbi";

const catalog = buildFixtureCatalog();

function spec(partial: Record<string, unknown>) {
  return ReportSpecSchema.parse({
    specVersion: "0.1",
    chart: "bar",
    measures: ["Total Sales"],
    groupBy: [],
    filters: [],
    sourceQuestion: "test",
    ...partial,
  });
}

describe("DAX compilation", () => {
  it("emits one query per chart, ordered by the time axis", () => {
    const { dax } = compile(spec({ chart: "line", groupBy: ["Date.Month"] }), catalog);
    expect(dax).toContain("SUMMARIZECOLUMNS(");
    expect(dax).toContain("'Date'[Month]");
    expect(dax).toContain('"Total Sales", [Total Sales]');
    expect(dax).toContain("ORDER BY 'Date'[Month] ASC");
    expect(dax.match(/EVALUATE/g)).toHaveLength(1);
  });

  it("defaults a non-time grouping to biggest first", () => {
    const { dax } = compile(spec({ groupBy: ["Region.Region"] }), catalog);
    expect(dax).toContain("ORDER BY [Total Sales] DESC");
  });

  it("uses ROW rather than SUMMARIZECOLUMNS when nothing is grouped", () => {
    const { dax } = compile(spec({ chart: "table" }), catalog);
    expect(dax).toContain("ROW(");
    expect(dax).not.toContain("SUMMARIZECOLUMNS");
  });

  it("wraps ungrouped totals in CALCULATETABLE when filtered", () => {
    const { dax } = compile(
      spec({ chart: "table", filters: [{ field: "Region.Region", op: "eq", value: "West" }] }),
      catalog,
    );
    expect(dax).toContain("CALCULATETABLE(");
    expect(dax).toContain('TREATAS({ "West" }, \'Region\'[Region])');
  });

  it("uses TREATAS for equality and FILTER for range comparisons", () => {
    const { dax } = compile(
      spec({
        groupBy: ["Product.Category"],
        filters: [
          { field: "Channel.Channel", op: "in", value: ["Retail", "Food Service"] },
          { field: "Date.Date", op: "gte", value: "2025-01-01" },
        ],
      }),
      catalog,
    );
    expect(dax).toContain('TREATAS({ "Retail", "Food Service" }, \'Channel\'[Channel])');
    expect(dax).toContain("FILTER(ALL('Date'[Date]), 'Date'[Date] >= DATE(2025, 1, 1))");
  });

  it("asks for one row more than the limit so truncation can be detected", () => {
    const { plan, dax } = compile(spec({ groupBy: ["Product.Category"], limit: 3 }), catalog);
    expect(plan.limit).toBe(3);
    expect(dax).toContain("TOPN(\n    4,");
  });

  it("orders by the model's own sort column rather than the alphabet", () => {
    // A month-name column sorted by a month-number column: the exact shape that
    // puts April before January on every line chart if you ignore it.
    const withSortColumn = {
      ...catalog,
      dimensions: catalog.dimensions.map((d) =>
        d.id === "Date.Month" ? { ...d, sortByColumn: "MonthNumber" } : d,
      ),
    };
    const { plan, dax } = compile(spec({ chart: "line", groupBy: ["Date.Month"] }), withSortColumn);

    expect(plan.orderColumns).toHaveLength(1);
    expect(dax).toContain("'Date'[MonthNumber]");
    expect(dax).toContain("ORDER BY 'Date'[MonthNumber] ASC");
  });

  it("does not add a sort column that is already being grouped by", () => {
    const withSortColumn = {
      ...catalog,
      dimensions: catalog.dimensions.map((d) => (d.id === "Date.Month" ? { ...d, sortByColumn: "Year" } : d)),
    };
    const { plan } = compile(
      spec({ chart: "table", groupBy: ["Date.Month", "Date.Year"], sort: { by: "Date.Month", direction: "asc" } }),
      withSortColumn,
    );
    expect(plan.orderColumns).toHaveLength(0);
  });

  it("is a pure function of the plan", () => {
    const plan = toPlan(spec({ chart: "line", groupBy: ["Date.Month"] }), catalog);
    expect(toDax(plan)).toBe(toDax(plan));
  });
});

describe("escaping", () => {
  it("doubles quotes in string literals so a value cannot close its own literal", () => {
    expect(daxString('West" , "East')).toBe('"West"" , ""East"');
  });

  it("escapes table and column identifiers", () => {
    expect(daxTable("O'Brien")).toBe("'O''Brien'");
    expect(daxColumn("Sales", "Amount]")).toBe("'Sales'[Amount]]]");
  });

  it("keeps a hostile filter value inside a literal", () => {
    const { dax } = compile(
      spec({
        groupBy: ["Product.Category"],
        // The only user-influenced text that reaches DAX at all.
        filters: [{ field: "Region.Region", op: "eq", value: 'West") EVALUATE ROW("x",1) --' }],
      }),
      catalog,
    );
    expect(dax).toContain('TREATAS({ "West"") EVALUATE ROW(""x"",1) --" }');
    // The word EVALUATE appears inside the literal, but never as a statement.
    expect(dax.match(/^EVALUATE/gm)).toHaveLength(1);
  });

  it("refuses to emit a non-finite number", () => {
    // The schema rejects NaN first; this is the backstop underneath it.
    expect(() => daxNumber(Number.NaN)).toThrow(/non-finite/);
    expect(() => daxNumber(Number.POSITIVE_INFINITY)).toThrow(/non-finite/);
    expect(daxNumber(2025)).toBe("2025");
  });
});
