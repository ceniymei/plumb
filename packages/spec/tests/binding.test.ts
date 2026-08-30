import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "../src/fixture/index.js";
import { ReportSpecSchema } from "../src/types/spec.js";
import { ReportDocSchema } from "../src/types/report.js";
import { bindSpec, rebind, describeRebind } from "../src/binding.js";
import type { Catalog } from "../src/types/catalog.js";

const catalog = buildFixtureCatalog();
const AT = "2026-01-01T00:00:00.000Z";

const spec = ReportSpecSchema.parse({
  specVersion: "0.1",
  chart: "bar",
  measures: ["Total Sales"],
  groupBy: ["Region.Region"],
  filters: [{ field: "Product.Category", op: "eq", value: "Sparkling" }],
  sort: { by: "Total Sales", direction: "desc" },
  sourceQuestion: "sales by region",
});

/** The model as it might look after the data team renames something. */
function renamed(from: string, to: string, kind: "measure" | "dimension"): Catalog {
  if (kind === "measure") {
    return { ...catalog, measures: catalog.measures.map((m) => (m.id === from ? { ...m, id: to, name: to } : m)) };
  }
  return {
    ...catalog,
    dimensions: catalog.dimensions.map((d) => (d.id === from ? { ...d, id: to, name: to } : d)),
  };
}

describe("saving", () => {
  it("records a stable id for every reference", () => {
    const saved = bindSpec(spec, catalog, AT);
    expect(saved.bindings.map((b) => `${b.kind}:${b.id}`).sort()).toEqual([
      "dimension:Product.Category",
      "dimension:Region.Region",
      "measure:Total Sales",
    ]);
    expect(saved.fullyBound).toBe(true);
  });

  it("says so when the model could not supply a stable id", () => {
    // Average Order Value has none in the fixture, on purpose. A save that
    // cannot promise durability should admit it now, not fail obscurely later.
    const weakSpec = ReportSpecSchema.parse({ ...spec, measures: ["Average Order Value"], sort: null });
    expect(bindSpec(weakSpec, catalog, AT).fullyBound).toBe(false);
  });
});

describe("reopening", () => {
  it("changes nothing when the model has not moved", () => {
    const result = rebind(bindSpec(spec, catalog, AT), catalog);
    expect(result.renames).toEqual([]);
    expect(result.broken).toEqual([]);
    expect(result.spec).toEqual(spec);
  });

  it("follows a renamed measure and rewrites every reference to it", () => {
    const saved = bindSpec(spec, catalog, AT);
    const result = rebind(saved, renamed("Total Sales", "Net Sales", "measure"));

    expect(result.broken).toEqual([]);
    expect(result.renames).toEqual([{ from: "Total Sales", to: "Net Sales", kind: "measure" }]);
    expect(result.spec.measures).toEqual(["Net Sales"]);
    // sort.by points at the same measure and has to move with it.
    expect(result.spec.sort?.by).toBe("Net Sales");
  });

  it("follows a renamed dimension in groupBy and in filters", () => {
    const saved = bindSpec(spec, catalog, AT);
    const result = rebind(saved, renamed("Product.Category", "Product.Range", "dimension"));

    expect(result.spec.filters[0]!.field).toBe("Product.Range");
    expect(result.renames).toEqual([{ from: "Product.Category", to: "Product.Range", kind: "dimension" }]);
  });

  it("reports a reference the model no longer has, rather than running it", () => {
    const saved = bindSpec(spec, catalog, AT);
    const removed: Catalog = { ...catalog, measures: catalog.measures.filter((m) => m.id !== "Total Sales") };
    const result = rebind(saved, removed);

    expect(result.broken).toEqual([{ id: "Total Sales", kind: "measure", stableId: "m-8c1f" }]);
    expect(describeRebind(result)).toContain('measure "Total Sales" is no longer in the model');
  });

  it("flags a name match after the saved identity disappeared", () => {
    // The dangerous case: something was deleted and something else took its
    // name. The name still resolves, and it may mean something different.
    const saved = bindSpec(spec, catalog, AT);
    const recreated: Catalog = {
      ...catalog,
      measures: catalog.measures.map((m) => (m.id === "Total Sales" ? { ...m, stableId: "m-different" } : m)),
    };
    const result = rebind(saved, recreated);

    expect(result.broken).toEqual([]);
    expect(result.weak).toEqual([{ id: "Total Sales", kind: "measure", reason: "stable-id-gone-name-matched" }]);
    expect(describeRebind(result)[0]).toMatch(/may be a different object/);
  });

  it("prefers identity over name when both are present but disagree", () => {
    // "Total Sales" now names a *different* measure, and the original lives on
    // under a new name. Following the name would silently swap the definition.
    const shuffled: Catalog = {
      ...catalog,
      measures: catalog.measures.map((m) => {
        if (m.id === "Total Sales") return { ...m, id: "Net Sales", name: "Net Sales" };
        if (m.id === "Total Cost") return { ...m, id: "Total Sales", name: "Total Sales" };
        return m;
      }),
    };
    const result = rebind(bindSpec(spec, catalog, AT), shuffled);
    expect(result.spec.measures).toEqual(["Net Sales"]);
  });
});

describe("reports rebind the same way as single charts", () => {
  const doc = ReportDocSchema.parse({
    specVersion: "0.2",
    title: "Test",
    subtitle: null,
    parameter: { field: "Product.Category", label: "Category" },
    filters: [{ field: "Region.Region", op: "eq", value: "West" }],
    sourceQuestion: "test",
    blocks: [
      { type: "kpi", title: "Headline", width: "full", filters: [], measures: ["Total Sales"] },
      {
        type: "chart",
        chart: "bar",
        title: "Total Sales by channel",
        width: "half",
        filters: [],
        measures: ["Total Sales"],
        groupBy: ["Channel.Channel"],
        sort: { by: "Total Sales", direction: "desc" },
      },
    ],
  });

  it("covers report filters, the parameter, and every block", () => {
    const saved = bindSpec(doc, catalog, AT);
    expect(saved.bindings.map((b) => b.id).sort()).toEqual([
      "Channel.Channel",
      "Product.Category",
      "Region.Region",
      "Total Sales",
    ]);
  });

  it("rewrites a rename everywhere it appears, including the parameter", () => {
    const saved = bindSpec(doc, catalog, AT);
    const result = rebind(saved, renamed("Product.Category", "Product.Range", "dimension"));
    expect(result.spec.parameter?.field).toBe("Product.Range");
  });

  it("rewrites a measure rename inside blocks and their sort", () => {
    const saved = bindSpec(doc, catalog, AT);
    const result = rebind(saved, renamed("Total Sales", "Net Sales", "measure"));
    expect(result.spec.blocks[0]!.measures).toEqual(["Net Sales"]);
    expect(result.spec.blocks[1]!.measures).toEqual(["Net Sales"]);
    const chart = result.spec.blocks[1]!;
    expect("sort" in chart ? chart.sort?.by : null).toBe("Net Sales");
  });

  it("produces a spec that still validates after rebinding", async () => {
    const { validateReport } = await import("../src/validate/validate-report.js");
    const target = renamed("Total Sales", "Net Sales", "measure");
    const result = rebind(bindSpec(doc, catalog, AT), target);
    expect(validateReport(result.spec, target).ok).toBe(true);
  });
});
