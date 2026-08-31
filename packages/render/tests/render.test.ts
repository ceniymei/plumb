import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { FixtureAdapter } from "@ceniy/plumb-spec/fixture";
import { compile } from "@ceniy/plumb-powerbi";
import { ReportSpecSchema } from "@ceniy/plumb-spec";
import { renderReport, renderRefusal } from "@ceniy/plumb-render";
import { BASE_CSS, REPORT_CSS, SINGLE_CSS } from "@ceniy/plumb-render";
import { normalizeRows } from "@ceniy/plumb-powerbi";

const catalog = buildFixtureCatalog();

const salesByRegion = ReportSpecSchema.parse({
  specVersion: "0.1",
  chart: "table",
  measures: ["Total Sales"],
  groupBy: ["Region.Region"],
  filters: [],
  sourceQuestion: "Total sales by region",
});

describe("row-level security", () => {
  it("gives the admin and the read-only user different results", async () => {
    const { plan } = compile(salesByRegion, catalog);
    const a = await new FixtureAdapter("a").run(plan);
    const b = await new FixtureAdapter("b").run(plan);

    expect(a.rows.length).toBeGreaterThan(b.rows.length);
    expect(JSON.stringify(a.rows)).not.toBe(JSON.stringify(b.rows));
  });

  it("restricts the read-only user to its own role", async () => {
    const { plan } = compile(salesByRegion, catalog);
    const b = await new FixtureAdapter("b").run(plan);
    expect(b.rows.map((r) => r["Region.Region"])).toEqual(["West"]);
  });

  it("applies the role before the user's own filters, so out-of-scope filters return nothing", async () => {
    const spec = ReportSpecSchema.parse({
      ...salesByRegion,
      filters: [{ field: "Region.Region", op: "eq", value: "APAC" }],
    });
    const { plan } = compile(spec, catalog);
    const b = await new FixtureAdapter("b").run(plan);
    expect(b.rows).toHaveLength(0);
  });

  it("does not leak a total that crosses the role boundary", async () => {
    const total = ReportSpecSchema.parse({
      specVersion: "0.1",
      chart: "table",
      measures: ["Total Sales"],
      groupBy: [],
      filters: [],
      sourceQuestion: "total sales",
    });
    const { plan } = compile(total, catalog);
    const a = await new FixtureAdapter("a").run(plan);
    const b = await new FixtureAdapter("b").run(plan);
    expect(Number(b.rows[0]!["Total Sales"])).toBeLessThan(Number(a.rows[0]!["Total Sales"]));
  });
});

describe("truncation", () => {
  it("reports truncation rather than silently dropping rows", async () => {
    const spec = ReportSpecSchema.parse({
      specVersion: "0.1",
      chart: "bar",
      measures: ["Total Sales"],
      groupBy: ["Date.Month"],
      filters: [],
      limit: 3,
      sourceQuestion: "sales by month",
    });
    const { plan } = compile(spec, catalog);
    const result = await new FixtureAdapter("a").run(plan);

    expect(result.rows).toHaveLength(3);
    expect(result.truncated).toBe(true);

    const html = await renderReport({ spec, catalog, result, limit: plan.limit });
    expect(html).toContain("Showing the first 3 rows only");
  });
});

describe("result key normalisation", () => {
  it("translates executeQueries column names into catalog ids", () => {
    const { plan } = compile(salesByRegion, catalog);
    const rows = normalizeRows([{ "Region[Region]": "West", "[Total Sales]": 12 }], plan);
    expect(rows[0]).toEqual({ "Region.Region": "West", "Total Sales": 12 });
  });
});

describe("render engine", () => {
  it("explains an empty result instead of drawing a blank chart", async () => {
    const spec = ReportSpecSchema.parse({
      ...salesByRegion,
      chart: "bar",
      filters: [{ field: "Region.Region", op: "eq", value: "APAC" }],
    });
    const { plan } = compile(spec, catalog);
    const result = await new FixtureAdapter("b").run(plan);

    const html = await renderReport({ spec, catalog, result, limit: plan.limit });
    expect(html).toContain("returned no rows");
    expect(html).not.toContain("<svg");
  });

  it("states whose access scope the figures belong to", async () => {
    const { plan } = compile(salesByRegion, catalog);
    const result = await new FixtureAdapter("b").run(plan);
    const html = await renderReport({ spec: salesByRegion, catalog, result, limit: plan.limit });

    expect(html).toContain("within your own access scope");
    expect(html).toContain("account-b@contoso.example");
    expect(html).toContain("Region West");
  });

  it("marks reports as user-built rather than approved", async () => {
    const { plan } = compile(salesByRegion, catalog);
    const result = await new FixtureAdapter("b").run(plan);
    const html = await renderReport({ spec: salesByRegion, catalog, result, limit: plan.limit });
    expect(html).toContain("not an approved report");
  });

  it("renders charts server-side, with no script tag and no external asset", async () => {
    const spec = ReportSpecSchema.parse({ ...salesByRegion, chart: "bar" });
    const { plan } = compile(spec, catalog);
    const result = await new FixtureAdapter("a").run(plan);
    const html = await renderReport({ spec, catalog, result, limit: plan.limit });

    expect(html).toContain("<svg");
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/src="https?:/);
  });

  it("escapes a hostile question rather than letting it become markup", () => {
    const html = renderRefusal('<img src=x onerror="alert(1)">', {
      reason: "measure_not_in_model",
      message: "No such measure.",
      missing: ["<b>profit</b>"],
    });
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).toContain("&lt;b&gt;profit&lt;/b&gt;");
  });
});

describe("the page shell", () => {
  /**
   * Nothing in this package emits a plain link — the server does, on the saved
   * list and on every page that explains a failure. Those pages borrow this
   * stylesheet, and when it says nothing about `a` they render in the browser's
   * blue-then-purple: the one colour on the page nobody chose.
   */
  it("styles links, so a page carrying one is not left to the browser's defaults", () => {
    for (const css of [BASE_CSS, SINGLE_CSS, REPORT_CSS]) {
      expect(css).toMatch(/(^|[\s}])a\s*\{[^}]*color:/);
    }
  });
});
