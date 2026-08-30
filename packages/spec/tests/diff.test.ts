import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "../src/fixture/index.js";
import { ReportDocSchema } from "../src/types/report.js";
import { diffReports } from "../src/diff.js";

const catalog = buildFixtureCatalog();

const base = ReportDocSchema.parse({
  specVersion: "0.2",
  title: "Sales",
  subtitle: null,
  filters: [],
  sourceQuestion: "how are sales",
  blocks: [
    { type: "kpi", title: "Headline", width: "full", filters: [], measures: ["Total Sales"] },
    {
      type: "chart", chart: "bar", title: "Total Sales by region", width: "half", filters: [],
      measures: ["Total Sales"], groupBy: ["Region.Region"],
    },
  ],
});

const change = (patch: (d: ReturnType<typeof ReportDocSchema.parse>) => void) => {
  const next = ReportDocSchema.parse(JSON.parse(JSON.stringify(base)));
  patch(next);
  return diffReports(base, next, catalog).map((c) => `${c.where}: ${c.text}`);
};

describe("what changed is computed, not narrated", () => {
  it("reports an added measure against the block it landed in", () => {
    expect(change((d) => { d.blocks[0]!.measures.push("Gross Margin %"); }))
      .toEqual(["Headline: added measure: Gross Margin %"]);
  });

  it("reads a one-for-one swap as a replacement", () => {
    // Two entries saying "added X" and "removed Y" describe the same act less
    // clearly than one saying "Y became X".
    expect(change((d) => { (d.blocks[1] as { groupBy: string[] }).groupBy = ["Product.Category"]; }))
      .toEqual(["Total Sales by region: grouping: Region → Category"]);
  });

  it("names a page filter once, using the dimension's display name", () => {
    expect(change((d) => { d.filters = [{ field: "Region.Region", op: "eq", value: "West" }]; }))
      .toEqual(["the page: added filter: Region = West"]);
  });

  it("treats a filter on the same field as a change, not a pair", () => {
    const withFilter = ReportDocSchema.parse({
      ...JSON.parse(JSON.stringify(base)),
      filters: [{ field: "Region.Region", op: "eq", value: "West" }],
    });
    const moved = ReportDocSchema.parse({
      ...JSON.parse(JSON.stringify(base)),
      filters: [{ field: "Region.Region", op: "eq", value: "East" }],
    });
    expect(diffReports(withFilter, moved, catalog).map((c) => c.text)).toEqual(["filter: Region = East"]);
  });

  it("notices a block appearing and disappearing", () => {
    expect(change((d) => { d.blocks.pop(); })).toEqual(["Total Sales by region: removed from the page"]);
  });

  it("says nothing when nothing moved", () => {
    expect(change(() => {})).toEqual([]);
  });

  it("reports a parameter being handed to the reader", () => {
    expect(change((d) => { d.parameter = { field: "Product.Category", label: "Category" }; }))
      .toEqual(["the page: the reader now chooses Category"]);
  });
});

describe("blocks are matched by what they show, not where they sit", () => {
  it("reports a removal as one change, not a cascade", () => {
    // Removing the middle block shifts everything below it. Positional matching
    // would call that three edits; it is one.
    const changes = change((d) => { d.blocks.splice(0, 1); });
    expect(changes).toEqual(["Headline: removed from the page"]);
  });

  it("reports an insertion as one change", () => {
    const changes = change((d) => {
      d.blocks.unshift({
        type: "chart", chart: "bar", title: "Order Count by channel", width: "half", filters: [],
        measures: ["Order Count"], groupBy: ["Channel.Channel"], sort: null, limit: null,
      } as (typeof d.blocks)[number]);
    });
    expect(changes).toEqual(["Order Count by channel: added to the page"]);
  });

  it("still follows a block that was renamed in place", () => {
    const changes = change((d) => { d.blocks[0]!.title = "The numbers"; });
    expect(changes).toEqual(['The numbers: title: “Headline” → “The numbers”']);
  });

  it("pairs a block whose measures and title both changed", () => {
    const changes = change((d) => {
      d.blocks[0]!.title = "Margin";
      d.blocks[0]!.measures = ["Gross Margin %"];
    });
    expect(changes).toContain("Margin: measure: Total Sales → Gross Margin %");
    expect(changes).not.toContain("Margin: added to the page");
  });
});
