import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { FixtureAdapter } from "@ceniy/plumb-spec/fixture";
import { ReportDocSchema } from "@ceniy/plumb-spec";
import { effectiveFilters, toValidatable, validateReport } from "@ceniy/plumb-spec";
import { executeReport } from "../src/execute.js";
import { renderReportPage } from "@ceniy/plumb-render";

const catalog = buildFixtureCatalog();

function report(partial: Record<string, unknown> = {}) {
  return {
    specVersion: "0.2",
    title: "Test report",
    subtitle: null,
    filters: [],
    sourceQuestion: "test",
    blocks: [
      { type: "kpi", title: "Headline", width: "full", filters: [], measures: ["Total Sales"] },
    ],
    ...partial,
  };
}

function rules(input: unknown): string[] {
  return rulesFor(input, catalog);
}

function rulesFor(input: unknown, against: typeof catalog): string[] {
  const result = validateReport(input, against);
  return result.ok ? [] : result.errors.map((e) => e.rule);
}

describe("filter inheritance", () => {
  const doc = ReportDocSchema.parse(
    report({
      filters: [{ field: "Region.Region", op: "eq", value: "West" }],
      blocks: [
        {
          type: "chart",
          chart: "bar",
          title: "By category",
          width: "half",
          filters: [{ field: "Channel.Channel", op: "eq", value: "Retail" }],
          measures: ["Total Sales"],
          groupBy: ["Product.Category"],
        },
      ],
    }),
  );

  it("applies the report's filters to every block", () => {
    const filters = effectiveFilters(doc, doc.blocks[0]!);
    expect(filters.map((f) => f.field)).toEqual(["Region.Region", "Channel.Channel"]);
  });

  it("puts the report's filters first, so a block narrows rather than replaces", () => {
    expect(effectiveFilters(doc, doc.blocks[0]!)[0]!.value).toBe("West");
  });

  it("validates the merged shape, which is what will actually run", () => {
    const merged = toValidatable(doc, doc.blocks[0]!);
    expect(merged.filters).toHaveLength(2);
    expect(merged.groupBy).toEqual(["Product.Category"]);
  });

  it("carries the inherited filter into the query plan, not just the validation", async () => {
    // Asserted on the plan rather than on query text: the plan is what every
    // adapter receives, so this stays true whatever language the data source
    // speaks.
    const results = await executeReport({ report: doc, catalog, adapter: new FixtureAdapter("a") });
    const filters = results.blocks[0]!.plan.filters;
    expect(filters.map((f) => [f.field.id, f.values[0]])).toEqual([
      ["Region.Region", "West"],
      ["Channel.Channel", "Retail"],
    ]);
  });

  it("rejects a report-level filter on a measure, which would change what the number means", () => {
    expect(
      rules(report({ filters: [{ field: "Total Sales", op: "gte", value: 100 }] })),
    ).toContain("4.4-filter-type");
  });
});

describe("every v0.1 rule still applies to every block", () => {
  it("rejects an invented measure inside a block", () => {
    expect(
      rules(report({ blocks: [{ type: "kpi", title: "x", width: "full", filters: [], measures: ["Net Profit"] }] })),
    ).toContain("4.1-unknown-measure");
  });

  it("rejects a line chart on an unorderable axis inside a block", () => {
    expect(
      rules(
        report({
          blocks: [
            {
              type: "chart",
              chart: "line",
              title: "x",
              width: "full",
              filters: [],
              measures: ["Total Sales"],
              groupBy: ["Region.Region"],
            },
          ],
        }),
      ),
    ).toContain("4.3-chart-shape");
  });

  it("reports the failing block by index", () => {
    const result = validateReport(
      report({
        blocks: [
          { type: "kpi", title: "ok", width: "full", filters: [], measures: ["Total Sales"] },
          { type: "kpi", title: "bad", width: "full", filters: [], measures: ["Net Profit"] },
        ],
      }),
      catalog,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]!.path).toMatch(/^blocks\.1\./);
  });
});

describe("donut", () => {
  const donut = (extra: Record<string, unknown>) =>
    report({
      blocks: [
        {
          type: "chart",
          chart: "donut",
          title: "Share",
          width: "half",
          filters: [],
          measures: ["Total Sales"],
          groupBy: ["Region.Region"],
          ...extra,
        },
      ],
    });

  it("accepts one measure split by one dimension", () => {
    expect(validateReport(donut({}), catalog).ok).toBe(true);
  });

  it("rejects two measures, because a donut has one whole to divide", () => {
    expect(rules(donut({ measures: ["Total Sales", "Total Cost"] }))).toContain("4.3-chart-shape");
  });

  it("rejects too many slices to read", () => {
    expect(rules(donut({ limit: 25 }))).toContain("4.3-chart-shape");
  });
});

describe("titles cannot misdescribe the block", () => {
  it("rejects a title naming a measure the block does not read", () => {
    // The failure mode this exists for: prose that is confidently wrong, over a
    // chart the reader has no way to check it against.
    expect(
      rules(
        report({
          blocks: [
            {
              type: "chart",
              chart: "bar",
              title: "Gross Margin % by category",
              width: "full",
              filters: [],
              measures: ["Total Sales"],
              groupBy: ["Product.Category"],
            },
          ],
        }),
      ),
    ).toContain("4.5-title-claim");
  });

  it("allows a title that names the measure it does read", () => {
    expect(
      validateReport(
        report({
          blocks: [
            {
              type: "chart",
              chart: "bar",
              title: "Total Sales by category",
              width: "full",
              filters: [],
              measures: ["Total Sales"],
              groupBy: ["Product.Category"],
            },
          ],
        }),
        catalog,
      ).ok,
    ).toBe(true);
  });

  it("does not trip on ordinary words that happen to appear in a measure name", () => {
    expect(
      validateReport(
        report({
          blocks: [
            {
              type: "chart",
              chart: "bar",
              title: "Where the orders come from",
              width: "full",
              filters: [],
              measures: ["Order Count"],
              groupBy: ["Region.Region"],
            },
          ],
        }),
        catalog,
      ).ok,
    ).toBe(true);
  });
});

describe("execution", () => {
  const doc = ReportDocSchema.parse(
    report({
      blocks: [
        { type: "kpi", title: "Headline", width: "full", filters: [], measures: ["Total Sales"] },
        {
          type: "chart",
          chart: "bar",
          title: "Total Sales by region",
          width: "half",
          filters: [],
          measures: ["Total Sales"],
          groupBy: ["Region.Region"],
        },
        {
          type: "table",
          title: "Total Sales detail",
          width: "half",
          filters: [],
          measures: ["Total Sales"],
          groupBy: ["Region.Region"],
        },
      ],
    }),
  );

  it("issues one query per distinct plan and shares the rest", async () => {
    const results = await executeReport({ report: doc, catalog, adapter: new FixtureAdapter("a") });
    // The chart and the table ask the same question, so it is asked once.
    expect(results.queriesIssued).toBe(2);
    expect(results.blocks.filter((b) => b.shared)).toHaveLength(1);
    expect(results.blocks.every((b) => b.result.rows.length > 0)).toBe(true);
  });

  it("rejects a report that repeats the same view", () => {
    expect(
      rules(
        report({
          blocks: [
            { type: "kpi", title: "A", width: "full", filters: [], measures: ["Total Sales"] },
            { type: "kpi", title: "B", width: "full", filters: [], measures: ["Total Sales"] },
          ],
        }),
      ),
    ).toContain("4.5-shape");
  });
});

describe("rendering", () => {
  it("shows the page scope once and the measures behind every block", async () => {
    const doc = ReportDocSchema.parse(
      report({
        filters: [{ field: "Region.Region", op: "eq", value: "West" }],
        blocks: [
          {
            type: "chart",
            chart: "bar",
            title: "Total Sales by category",
            width: "half",
            filters: [],
            measures: ["Total Sales"],
            groupBy: ["Product.Category"],
          },
        ],
      }),
    );

    const results = await executeReport({ report: doc, catalog, adapter: new FixtureAdapter("a") });
    const html = await renderReportPage({ report: doc, catalog, results });

    expect(html).toContain("Applies to every view on this page");
    expect(html).toContain("provenance");
    expect(html).toContain("<svg");
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/src="https?:/);
  });

  it("keeps the rest of the page when one block fails", async () => {
    const doc = ReportDocSchema.parse(
      report({
        blocks: [
          { type: "kpi", title: "Headline", width: "full", filters: [], measures: ["Total Sales"] },
          {
            type: "chart",
            chart: "bar",
            title: "Total Sales by region",
            width: "half",
            filters: [],
            measures: ["Total Sales"],
            groupBy: ["Region.Region"],
          },
        ],
      }),
    );

    const adapter = new FixtureAdapter("a");
    let call = 0;
    const original = adapter.run.bind(adapter);
    adapter.run = async (plan) => {
      call += 1;
      if (call === 2) throw new Error("simulated query failure");
      return original(plan);
    };

    const results = await executeReport({ report: doc, catalog, adapter, concurrency: 1 });
    const html = await renderReportPage({ report: doc, catalog, results });

    expect(results.blocks.filter((b) => b.error)).toHaveLength(1);
    expect(html).toContain("could not be loaded");
    // The block that worked is still on the page and still correct.
    expect(html).toContain("Headline");
    expect(html).toContain("The rest of the page is unaffected and still correct");
  });

  it("does not claim the rest of the page is fine when every block failed", async () => {
    const doc = ReportDocSchema.parse(
      report({
        blocks: [
          { type: "kpi", title: "Headline", width: "full", filters: [], measures: ["Total Sales"] },
          {
            type: "chart",
            chart: "bar",
            title: "Total Sales by region",
            width: "half",
            filters: [],
            measures: ["Total Sales"],
            groupBy: ["Region.Region"],
          },
        ],
      }),
    );

    // What an expired token looks like from up here: nothing works, and every
    // block fails for the same reason.
    const adapter = new FixtureAdapter("a");
    adapter.run = async () => {
      throw new Error("executeQueries failed with 403. The access token expired.");
    };

    const results = await executeReport({ report: doc, catalog, adapter, concurrency: 1 });
    const html = await renderReportPage({ report: doc, catalog, results });

    expect(results.blocks.filter((b) => b.error)).toHaveLength(2);
    expect(html).toContain("Nothing on this page loaded");
    expect(html).not.toContain("The rest of the page is unaffected");
  });
});

describe("a parameter the reader chooses", () => {
  const parameterised = (extra: Record<string, unknown> = {}) =>
    report({
      parameter: { field: "Product.Category", label: "Category" },
      blocks: [
        {
          type: "chart",
          chart: "bar",
          title: "Total Sales by region",
          width: "half",
          filters: [],
          measures: ["Total Sales"],
          groupBy: ["Region.Region"],
        },
      ],
      ...extra,
    });

  it("accepts a dimension whose whole domain is known", () => {
    expect(validateReport(parameterised(), catalog).ok).toBe(true);
  });

  it("refuses a dimension whose values were only sampled", () => {
    // A control listing 50 of 18,000 values does not look partial to a reader.
    // It looks like the answer.
    const sampled = {
      ...catalog,
      dimensions: catalog.dimensions.map((d) =>
        d.id === "Product.Category" ? { ...d, sampleValuesComplete: false } : d,
      ),
    };
    const result = validateReport(parameterised(), sampled);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.rule)).toContain("4.4-parameter-domain");
    expect(result.errors[0]!.message).toMatch(/whole set/i);
  });

  it("refuses a domain too large to build a page per value", () => {
    const wide = {
      ...catalog,
      dimensions: catalog.dimensions.map((d) =>
        d.id === "Product.Category"
          ? { ...d, sampleValues: Array.from({ length: 40 }, (_, i) => `v${i}`), sampleValuesComplete: true }
          : d,
      ),
    };
    expect(rulesFor(parameterised(), wide)).toContain("4.4-parameter-domain");
  });

  it("refuses a fixed filter on the field the reader controls", () => {
    // Otherwise the choice and the filter contradict each other, and which wins
    // depends on evaluation order rather than on anything a reader can see.
    expect(
      rulesFor(
        parameterised({ filters: [{ field: "Product.Category", op: "eq", value: "Sparkling" }] }),
        catalog,
      ),
    ).toContain("4.5-shape");
  });

  it("refuses a block that filters the field the reader controls", () => {
    expect(
      rulesFor(
        parameterised({
          blocks: [
            {
              type: "kpi",
              title: "Headline",
              width: "full",
              filters: [{ field: "Product.Category", op: "eq", value: "Sparkling" }],
              measures: ["Total Sales"],
            },
          ],
        }),
        catalog,
      ),
    ).toContain("4.5-shape");
  });

  it("runs the whole page once per value, and each variant carries its own filter", async () => {
    const doc = ReportDocSchema.parse(parameterised());
    const results = await executeReport({ report: doc, catalog, adapter: new FixtureAdapter("a") });

    const values = catalog.dimensions.find((d) => d.id === "Product.Category")!.sampleValues;
    expect(results.variants).toHaveLength(values.length);
    expect(results.queriesIssued).toBe(values.length);

    for (const variant of results.variants) {
      const chosen = variant.blocks[0]!.plan.filters.find((f) => f.field.id === "Product.Category");
      expect(chosen?.values).toEqual([variant.value]);
    }
  });

  it("renders one hidden variant per value, switched by a control", async () => {
    const doc = ReportDocSchema.parse(parameterised());
    const results = await executeReport({ report: doc, catalog, adapter: new FixtureAdapter("a") });
    const html = await renderReportPage({ report: doc, catalog, results });

    const values = catalog.dimensions.find((d) => d.id === "Product.Category")!.sampleValues;
    for (const value of values) {
      expect(html).toContain(`<option value="${value}"`);
      expect(html).toContain(`data-variant="${value}"`);
    }

    // Exactly one variant visible on load.
    expect(html.match(/data-variant="[^"]+"(?! hidden)/g)).toHaveLength(1);
    expect(html).toContain("report-parameter");
  });

  it("carries no script at all when there is no parameter", async () => {
    const doc = ReportDocSchema.parse(report());
    const results = await executeReport({ report: doc, catalog, adapter: new FixtureAdapter("a") });
    const html = await renderReportPage({ report: doc, catalog, results });
    expect(html).not.toContain("<script");
  });
})

describe("measures sharing one axis", () => {
  const twoMeasures = (measures: string[]) =>
    report({
      blocks: [
        {
          type: "chart",
          chart: "bar",
          title: "By region",
          width: "half",
          filters: [],
          measures,
          groupBy: ["Region.Region"],
        },
      ],
    });

  it("rejects a currency and a percentage on the same axis", () => {
    // 0.41 against 23,000,000 does not render small. It renders as nothing, and
    // the legend still promises two series.
    expect(rules(twoMeasures(["Total Sales", "Gross Margin %"]))).toContain("4.3-axis-scale");
  });

  it("allows two measures of the same kind", () => {
    expect(validateReport(twoMeasures(["Total Sales", "Total Cost"]), catalog).ok).toBe(true);
  });

  it("still allows mixed kinds in a table, where each has its own column", () => {
    expect(
      validateReport(
        report({
          blocks: [
            {
              type: "table",
              title: "Detail",
              width: "full",
              filters: [],
              measures: ["Total Sales", "Gross Margin %"],
              groupBy: ["Region.Region"],
            },
          ],
        }),
        catalog,
      ).ok,
    ).toBe(true);
  });
})
