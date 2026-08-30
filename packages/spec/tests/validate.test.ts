import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { validateSpec } from "@ceniy/plumb-spec";

const catalog = buildFixtureCatalog();

function base(partial: Record<string, unknown> = {}) {
  return {
    specVersion: "0.1",
    chart: "bar",
    measures: ["Total Sales"],
    groupBy: ["Region.Region"],
    filters: [],
    sourceQuestion: "test",
    ...partial,
  };
}

function rules(input: unknown): string[] {
  return rulesFor(input, catalog);
}

function rulesFor(input: unknown, against: typeof catalog): string[] {
  const result = validateSpec(input, against);
  return result.ok ? [] : result.errors.map((e) => e.rule);
}

describe("4.1 every id must exist in the catalog", () => {
  it("accepts a spec built only from catalog ids", () => {
    expect(validateSpec(base(), catalog).ok).toBe(true);
  });

  it("rejects an invented measure", () => {
    expect(rules(base({ measures: ["Net Profit"] }))).toContain("4.1-unknown-measure");
  });

  it("rejects an invented dimension", () => {
    expect(rules(base({ groupBy: ["Sales.Salesperson"] }))).toContain("4.1-unknown-dimension");
  });

  it("rejects an invented filter field", () => {
    expect(rules(base({ filters: [{ field: "Customer.Name", op: "eq", value: "x" }] }))).toContain("4.1-unknown-dimension");
  });
});

describe("4.1 the grouping must be able to filter the measure", () => {
  it("accepts a dimension joined to the measure's table", () => {
    expect(validateSpec(base({ groupBy: ["Product.Category"] }), catalog).ok).toBe(true);
  });

  it("rejects a grouping with no join path, because it would silently show the grand total", () => {
    // The failure this rule exists for: no error, no empty result, just the same
    // number repeated against every group.
    const orphaned = {
      ...catalog,
      relationships: catalog.relationships.filter((r) => r.toTable !== "Product"),
    };
    const result = validateSpec(base({ groupBy: ["Product.Category"] }), orphaned);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.rule)).toContain("4.1-unrelated-dimension");
    expect(result.errors[0]!.message).toMatch(/grand total/);
  });

  it("rejects a filter that would have no effect", () => {
    const orphaned = {
      ...catalog,
      relationships: catalog.relationships.filter((r) => r.toTable !== "Region"),
    };
    const spec = base({ groupBy: ["Product.Category"], filters: [{ field: "Region.Region", op: "eq", value: "West" }] });
    expect(rulesFor(spec, orphaned)).toContain("4.1-unrelated-dimension");
  });

  it("stays silent when the relationships were never retrieved", () => {
    // Absent is not the same as none. Blocking on missing metadata would make
    // the catalog's completeness a correctness dependency.
    const unknown = { ...catalog, relationshipsKnown: false, relationships: [] };
    expect(validateSpec(base({ groupBy: ["Product.Category"] }), unknown).ok).toBe(true);
  });
});

describe("4.2 no expression may ride in on a string field", () => {
  it("rejects DAX smuggled into a measure id", () => {
    expect(rules(base({ measures: ["DIVIDE([Total Sales] - [Total Cost], [Total Sales])"] }))).toContain(
      "4.2-expression-in-spec",
    );
  });

  it("rejects a calculated filter value", () => {
    expect(rules(base({ filters: [{ field: "Date.Date", op: "gte", value: "DATEADD(TODAY(), -30, DAY)" }] }))).toContain(
      "4.2-expression-in-spec",
    );
  });

  it("rejects unknown keys outright", () => {
    expect(rules(base({ dax: "EVALUATE Sales" }))).toContain("schema");
  });
});

describe("4.3 chart type has to match the data shape", () => {
  it("rejects a line chart on an unorderable axis", () => {
    expect(rules(base({ chart: "line", groupBy: ["Region.Region"] }))).toContain("4.3-chart-shape");
  });

  it("accepts a line chart on a time axis", () => {
    expect(validateSpec(base({ chart: "line", groupBy: ["Date.Month"] }), catalog).ok).toBe(true);
  });

  it("rejects a bar chart with nothing to put on the x axis", () => {
    expect(rules(base({ chart: "bar", groupBy: [] }))).toContain("4.3-chart-shape");
  });

  it("allows a single number as a table", () => {
    expect(validateSpec(base({ chart: "table", groupBy: [] }), catalog).ok).toBe(true);
  });
});

describe("4.4 filter values must be type-compatible", () => {
  it("rejects a non-numeric value on a numeric column", () => {
    expect(rules(base({ filters: [{ field: "Date.Year", op: "eq", value: "last year" }] }))).toContain("4.4-filter-type");
  });

  it("rejects a non-ISO value on a date column", () => {
    expect(rules(base({ filters: [{ field: "Date.Date", op: "gte", value: "January" }] }))).toContain("4.4-filter-type");
  });

  it("rejects a value a fully-enumerated column cannot contain", () => {
    // Region's sample list is the whole domain, so "Antarctica" is provably wrong.
    expect(rules(base({ filters: [{ field: "Region.Region", op: "eq", value: "Antarctica" }] }))).toContain(
      "4.4-filter-type",
    );
  });

  it("allows an unseen value on a column whose values were only sampled", () => {
    // The killer case on a real model: sampling the first 50 product names must
    // not turn every filter on the 51st into a validation failure.
    const sampled = {
      ...catalog,
      dimensions: catalog.dimensions.map((d) =>
        d.id === "Region.Region" ? { ...d, sampleValuesComplete: false } : d,
      ),
    };
    // Asserted against rule 4.4 specifically: a sampled dimension also trips the
    // high-cardinality chart rule, which is a different concern.
    const spec = base({ filters: [{ field: "Region.Region", op: "eq", value: "Antarctica" }], limit: 10 });
    expect(rulesFor(spec, sampled)).not.toContain("4.4-filter-type");
  });

  it("accepts a real value", () => {
    expect(validateSpec(base({ filters: [{ field: "Region.Region", op: "eq", value: "West" }] }), catalog).ok).toBe(true);
  });

  it("rejects a range operator carrying a list", () => {
    expect(rules(base({ filters: [{ field: "Date.Year", op: "gte", value: [2024, 2025] }] }))).toContain("4.4-filter-type");
  });
});

describe("4.5 structural rules", () => {
  it("rejects sorting by something not in the spec", () => {
    expect(rules(base({ sort: { by: "Gross Margin %", direction: "desc" } }))).toContain("4.5-sort-target");
  });

  it("rejects a repeated grouping", () => {
    expect(rules(base({ chart: "table", groupBy: ["Region.Region", "Region.Region"] }))).toContain("4.5-shape");
  });

  it("rejects a limit above the API row cap", () => {
    expect(rules(base({ limit: 200000 }))).toContain("schema");
  });
});

describe("failures name the rule that tripped", () => {
  it("reports every broken rule, not just the first", () => {
    const result = validateSpec(
      base({ chart: "line", measures: ["Net Profit"], groupBy: ["Region.Region"] }),
      catalog,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.length).toBeGreaterThan(1);
    for (const error of result.errors) {
      expect(error.rule).toBeTruthy();
      expect(error.path).toBeTruthy();
      expect(error.message.length).toBeGreaterThan(20);
    }
  });
});

describe("catalog inference on real-world identifiers", () => {
  it("recognises a time table whose name is underscore-separated", async () => {
    const { catalogFromInfoDax } = await import("@ceniy/plumb-powerbi");
    const built = catalogFromInfoDax(
      [],
      [
        { "[Table]": "adventureworks_calendar", "[Name]": "Date", "[DataType]": "Text", "[IsHidden]": "false" },
        { "[Table]": "adventureworks_products", "[Name]": "ProductName", "[DataType]": "Text", "[IsHidden]": "false" },
        { "[Table]": "fact_sales", "[Name]": "OrderDate", "[DataType]": "DateTime", "[IsHidden]": "false" },
      ],
      { modelId: "m", modelName: "m", retrievedAs: "user" },
    );

    // Lakehouse tables are underscore-named almost without exception, and \b
    // does not fire either side of an underscore.
    const calendarDate = built.dimensions.find((d) => d.id === "adventureworks_calendar.Date");
    expect(calendarDate?.isTime).toBe(true);
    expect(calendarDate?.orderable).toBe(true);

    expect(built.dimensions.find((d) => d.id === "fact_sales.OrderDate")?.isTime).toBe(true);
    expect(built.dimensions.find((d) => d.id === "adventureworks_products.ProductName")?.isTime).toBe(false);
  });

  it("drops keys and implicitly-aggregated numerics, keeping real groupings", async () => {
    const { catalogFromInfoDax } = await import("@ceniy/plumb-powerbi");
    const built = catalogFromInfoDax(
      [],
      [
        { "[Table]": "p", "[Name]": "ProductKey", "[DataType]": "Integer", "[IsHidden]": "false" },
        { "[Table]": "p", "[Name]": "ProductName", "[DataType]": "Text", "[IsHidden]": "false" },
        { "[Table]": "p", "[Name]": "RowNumber-2662979B", "[DataType]": "Integer", "[IsHidden]": "true" },
      ],
      { modelId: "m", modelName: "m", retrievedAs: "user" },
    );

    expect(built.dimensions.map((d) => d.id)).toEqual(["p.ProductName"]);
  });

  it("warns loudly when the model has no measures at all", async () => {
    const { catalogFromInfoDax } = await import("@ceniy/plumb-powerbi");
    const built = catalogFromInfoDax([], [], { modelId: "m", modelName: "m", retrievedAs: "user" });
    expect(built.warnings.join(" ")).toMatch(/no measures/i);
  });
});

describe("sample value completeness", () => {
  it("counts rows, not surviving values, so a blank row cannot fake completeness", async () => {
    const { summariseSampleValues } = await import("@ceniy/plumb-powerbi");

    // 51 rows for a limit of 50: one more than asked for, so the column has more
    // values than we hold. DAX VALUES() puts a blank in there, and filtering it
    // out first is what used to turn "truncated" into "complete".
    const rows = [{ v: null }, ...Array.from({ length: 50 }, (_, i) => ({ v: `value${i}` }))];
    const summary = summariseSampleValues(rows, 50);

    expect(summary.complete).toBe(false);
    expect(summary.values).toHaveLength(50);
    expect(summary.values).not.toContain("");
  });

  it("reports a small domain as complete", async () => {
    const { summariseSampleValues } = await import("@ceniy/plumb-powerbi");
    const summary = summariseSampleValues([{ v: "M" }, { v: "F" }, { v: null }], 50);
    expect(summary.complete).toBe(true);
    expect(summary.values).toEqual(["M", "F"]);
  });
});

describe("orderability of text columns", () => {
  async function audit(dim: Record<string, unknown>) {
    const { auditSampleValues } = await import("@ceniy/plumb-spec");
    const base = catalog.dimensions[0]!;
    const result = auditSampleValues({
      ...catalog,
      warnings: [],
      dimensions: [{ ...base, dataType: "string", orderable: true, sortByColumn: null, ...dim } as typeof base],
    });
    return result.dimensions[0]!;
  }

  it("keeps a year-first text column orderable", async () => {
    expect((await audit({ id: "Date.Month", sampleValues: ["2015-01", "2015-02"] })).orderable).toBe(true);
    expect((await audit({ id: "Date.Quarter", sampleValues: ["2015 Q1", "2015 Q2"] })).orderable).toBe(true);
  });

  it("marks a US-format text date unorderable", async () => {
    // "1/10/2016" sorts before "1/1/2017", and the resulting line chart still
    // goes somewhere, which is why nobody notices.
    expect((await audit({ id: "Sales.OrderDate", sampleValues: ["1/24/2017", "1/10/2016"] })).orderable).toBe(false);
  });

  it("trusts the model's own sort column over the text", async () => {
    // "May" does not sort alphabetically, and is not meant to — MonthNumber
    // exists precisely to say so, and the compiler orders by it.
    const dim = await audit({ id: "Date.MonthName", sampleValues: ["May", "April"], sortByColumn: "MonthNumber" });
    expect(dim.orderable).toBe(true);
  });
})

describe("high-cardinality groupings on a chart", () => {
  const wideCatalog = {
    ...catalog,
    dimensions: catalog.dimensions.map((d) =>
      d.id === "Product.Category" ? { ...d, sampleValuesComplete: false } : d,
    ),
  };

  it("requires a limit when the grouping has more values than we could enumerate", () => {
    // Without this you get a thousand bars: truncated, unreadable, and rendered
    // without complaint.
    expect(rulesFor(base({ chart: "bar", groupBy: ["Product.Category"] }), wideCatalog)).toContain("4.3-chart-shape");
  });

  it("accepts the same grouping once it is a top-N", () => {
    expect(validateSpec(base({ chart: "bar", groupBy: ["Product.Category"], limit: 10 }), wideCatalog).ok).toBe(true);
  });

  it("does not require a limit on a fully-enumerated dimension", () => {
    expect(validateSpec(base({ chart: "bar", groupBy: ["Region.Region"] }), catalog).ok).toBe(true);
  });

  it("leaves tables alone, where many rows are the point", () => {
    expect(
      validateSpec(base({ chart: "table", groupBy: ["Product.Category"] }), wideCatalog).ok,
    ).toBe(true);
  });
})

describe("time axes are exempt from the top-N rule", () => {
  it("allows a line chart across every month without a limit", () => {
    // Date.Month is sampled, but a top-N over it would take the largest months
    // rather than the latest, which answers a different question.
    expect(validateSpec(base({ chart: "line", groupBy: ["Date.Month"] }), catalog).ok).toBe(true);
  });
})

describe("a line chart may compare series", () => {
  it("accepts a second grouping as one line per value", () => {
    // "Sales by month for each region" is an ordinary chart, and the renderer
    // has always drawn it. Forbidding it was a limit of the rule, not the paper.
    expect(
      validateSpec(base({ chart: "line", groupBy: ["Date.Month", "Region.Region"] }), catalog).ok,
    ).toBe(true);
  });

  it("still refuses an unorderable x axis", () => {
    expect(rules(base({ chart: "line", groupBy: ["Region.Region"] }))).toContain("4.3-chart-shape");
  });

  it("refuses the orderable dimension being second, and says which way round", () => {
    // Drawn across region with a line per month: renders, means nothing.
    const result = validateSpec(base({ chart: "line", groupBy: ["Region.Region", "Date.Month"] }), catalog);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]!.message).toMatch(/Put the orderable dimension first/);
  });

  it("refuses a line chart with no grouping at all", () => {
    expect(rules(base({ chart: "line", groupBy: [] }))).toContain("4.3-chart-shape");
  });

  it("still refuses two groupings alongside two measures", () => {
    // Two series dimensions and two measures is more than one chart can carry.
    expect(
      rules(base({ chart: "line", groupBy: ["Date.Month", "Region.Region"], measures: ["Total Sales", "Total Cost"] })),
    ).toContain("4.3-chart-shape");
  });
})
