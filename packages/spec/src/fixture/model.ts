import type { Catalog } from "../types/catalog.js";
import { finish } from "../quality.js";

/**
 * A stand-in semantic model.
 *
 * It exists so Phases 3-6 can be exercised and scored before the Fabric
 * workspace is wired up, and so the evaluation set has a stable answer key.
 * It mirrors what checklist Phase 0 asks for:
 *   - a small star schema
 *   - two measures that are not plain sums (a ratio and a period comparison),
 *     which is what tests whether the model tries to author its own logic
 *   - one RLS role filtering a dimension with several distinct values
 *
 * Descriptions are deliberately uneven: some are good, some are thin. That is
 * what real models look like, and 2.4 wants the thin ones surfaced.
 */

export interface FactRow {
  date: string; // ISO day
  year: number;
  monthKey: number; // yyyymm, orderable
  month: string; // "2025-03"
  quarter: string; // "2025 Q1"
  region: string;
  country: string;
  category: string;
  channel: string;
  salesAmount: number;
  cost: number;
  orders: number;
}

const REGIONS: Array<{ region: string; country: string }> = [
  { region: "West", country: "United States" },
  { region: "East", country: "United States" },
  { region: "Central Europe", country: "Germany" },
  { region: "APAC", country: "Singapore" },
];

const CATEGORIES = ["Sparkling", "Still Water", "Juice", "Energy"];
const CHANNELS = ["Retail", "Food Service"];

/** Deterministic generator — the eval answer key must not move between runs. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

export function generateFacts(): FactRow[] {
  const rand = lcg(20250829);
  const rows: FactRow[] = [];

  for (const year of [2024, 2025]) {
    for (let month = 1; month <= 12; month++) {
      for (const { region, country } of REGIONS) {
        for (const category of CATEGORIES) {
          for (const channel of CHANNELS) {
            const seasonal = 1 + 0.25 * Math.sin(((month - 1) / 12) * 2 * Math.PI);
            const growth = year === 2025 ? 1.12 : 1;
            const regionScale = region === "West" ? 1.4 : region === "East" ? 1.1 : region === "APAC" ? 0.8 : 0.95;
            const categoryScale = category === "Sparkling" ? 1.8 : category === "Energy" ? 1.2 : 0.9;
            const channelScale = channel === "Retail" ? 1.3 : 0.7;

            const base = 40_000 * seasonal * growth * regionScale * categoryScale * channelScale;
            const noise = 0.85 + rand() * 0.3;
            const salesAmount = Math.round(base * noise);
            // Margin varies by category so "Gross Margin %" is not a constant.
            const marginRate = category === "Energy" ? 0.46 : category === "Sparkling" ? 0.38 : 0.29;
            const cost = Math.round(salesAmount * (1 - marginRate) * (0.95 + rand() * 0.1));
            const orders = Math.max(1, Math.round(salesAmount / (140 + rand() * 60)));

            rows.push({
              date: `${year}-${String(month).padStart(2, "0")}-01`,
              year,
              monthKey: year * 100 + month,
              month: `${year}-${String(month).padStart(2, "0")}`,
              quarter: `${year} Q${Math.ceil(month / 3)}`,
              region,
              country,
              category,
              channel,
              salesAmount,
              cost,
              orders,
            });
          }
        }
      }
    }
  }

  return rows;
}

/** Maps a catalog dimension id onto the fact row field that carries it. */
export const DIMENSION_FIELDS: Record<string, keyof FactRow> = {
  "Date.Month": "month",
  "Date.Quarter": "quarter",
  "Date.Year": "year",
  "Date.Date": "date",
  "Region.Region": "region",
  "Region.Country": "country",
  "Product.Category": "category",
  "Channel.Channel": "channel",
};

export interface MeasureDefinition {
  id: string;
  /** Evaluated over the rows in one group, with access to the full filtered set for period comparison. */
  evaluate: (group: FactRow[], context: { all: FactRow[]; group: FactRow[] }) => number | null;
}

function sum(rows: FactRow[], field: "salesAmount" | "cost" | "orders"): number {
  return rows.reduce((acc, r) => acc + r[field], 0);
}

export const MEASURE_DEFINITIONS: Record<string, MeasureDefinition> = {
  "Total Sales": { id: "Total Sales", evaluate: (g) => sum(g, "salesAmount") },
  "Total Cost": { id: "Total Cost", evaluate: (g) => sum(g, "cost") },
  "Order Count": { id: "Order Count", evaluate: (g) => sum(g, "orders") },
  "Gross Margin %": {
    id: "Gross Margin %",
    evaluate: (g) => {
      const sales = sum(g, "salesAmount");
      // A ratio, the way DAX DIVIDE returns it. The percent sign lives in the
      // format string, not in the number.
      return sales === 0 ? null : (sales - sum(g, "cost")) / sales;
    },
  },
  "Average Order Value": {
    id: "Average Order Value",
    evaluate: (g) => {
      const orders = sum(g, "orders");
      return orders === 0 ? null : sum(g, "salesAmount") / orders;
    },
  },
  "Sales YoY %": {
    id: "Sales YoY %",
    evaluate: (g, ctx) => {
      // Compare this group against the same group shifted back one year, over the
      // whole RLS-filtered set rather than the current filter — the same reason
      // the real measure uses SAMEPERIODLASTYEAR rather than a plain division.
      const current = sum(g, "salesAmount");
      const keys = new Set(g.map((r) => `${r.monthKey - 100}|${r.region}|${r.category}|${r.channel}`));
      const prior = ctx.all.filter((r) => keys.has(`${r.monthKey}|${r.region}|${r.category}|${r.channel}`));
      const priorSales = sum(prior, "salesAmount");
      return priorSales === 0 ? null : (current - priorSales) / priorSales;
    },
  },
};

export interface FixtureRole {
  name: string;
  /** Same shape as a Power BI RLS filter: a predicate on the fact rows. */
  filter: (row: FactRow) => boolean;
  description: string;
}

export const FIXTURE_ROLES: Record<string, FixtureRole> = {
  "Region West": {
    name: "Region West",
    filter: (r) => r.region === "West",
    description: "Sees only the West region.",
  },
  "EMEA Only": {
    name: "EMEA Only",
    filter: (r) => r.region === "Central Europe",
    description: "Sees only Central Europe.",
  },
};

export interface FixtureIdentity {
  username: string;
  /** null means no role — a workspace admin, who sees everything. This is the trap the checklist warns about. */
  role: string | null;
  label: string;
}

export const FIXTURE_IDENTITIES: Record<string, FixtureIdentity> = {
  a: { username: "account-a@contoso.example", role: null, label: "Account A (workspace admin, bypasses RLS)" },
  b: { username: "account-b@contoso.example", role: "Region West", label: "Account B (Build only, RLS role 'Region West')" },
  c: { username: "account-c@contoso.example", role: "EMEA Only", label: "Account C (Build only, RLS role 'EMEA Only')" },
};

export function buildFixtureCatalog(): Catalog {
  return finish({
    modelId: "fixture-beverage-sales",
    modelName: "Beverage Sales (fixture)",
    retrievedAs: "n/a",
    source: "fixture",
    measures: [
      {
        id: "Total Sales",
        name: "Total Sales",
        stableId: "m-8c1f",
        description: "Net sales value in USD, excluding tax and after trade discounts.",
        table: "Sales",
        kind: "currency",
        formatString: "\\$#,0",
      },
      {
        id: "Total Cost",
        name: "Total Cost",
        stableId: "m-4b7a",
        description: "Cost of goods sold in USD.",
        table: "Sales",
        kind: "currency",
        formatString: "\\$#,0",
      },
      {
        id: "Order Count",
        name: "Order Count",
        stableId: "m-91de",
        description: "Number of distinct customer orders.",
        table: "Sales",
        kind: "integer",
        formatString: "#,0",
      },
      {
        id: "Gross Margin %",
        name: "Gross Margin %",
        stableId: "m-2f60",
        description: "(Net sales - cost of goods sold) / net sales, as a percentage. The official margin definition; do not recompute it from Total Sales and Total Cost.",
        table: "Sales",
        kind: "percent",
        formatString: "0.0%",
      },
      {
        id: "Average Order Value",
        name: "Average Order Value",
        stableId: null,
        // Deliberately thin — 2.4 should flag this one.
        description: null,
        table: "Sales",
        kind: "currency",
        formatString: "\\$#,0.00",
      },
      {
        id: "Sales YoY %",
        name: "Sales YoY %",
        stableId: "m-77ab",
        description: "Growth in net sales against the same period one year earlier, as a percentage.",
        table: "Sales",
        kind: "percent",
        formatString: "0.0%",
      },
    ],
    relationshipsKnown: true,
    // A plain star: every dimension joins to the one fact table.
    relationships: [
      { fromTable: "Sales", fromColumn: "DateKey", toTable: "Date", toColumn: "Date", isActive: true },
      { fromTable: "Sales", fromColumn: "RegionKey", toTable: "Region", toColumn: "Region", isActive: true },
      { fromTable: "Sales", fromColumn: "ProductKey", toTable: "Product", toColumn: "Category", isActive: true },
      { fromTable: "Sales", fromColumn: "ChannelKey", toTable: "Channel", toColumn: "Channel", isActive: true },
    ],
    dimensions: [
      { stableId: "d-01", id: "Date.Date", table: "Date", column: "Date", name: "Date", description: "Calendar day.", dataType: "date", orderable: true, isTime: true, sampleValues: ["2024-01-01", "2025-06-01"], sampleValuesComplete: false, sortByColumn: null },
      { stableId: "d-02", id: "Date.Month", table: "Date", column: "Month", name: "Month", description: "Calendar month as yyyy-MM.", dataType: "string", orderable: true, isTime: true, sampleValues: ["2024-01", "2024-02", "2025-11", "2025-12"], sampleValuesComplete: false, sortByColumn: null },
      { stableId: "d-03", id: "Date.Quarter", table: "Date", column: "Quarter", name: "Quarter", description: "Calendar quarter.", dataType: "string", orderable: true, isTime: true, sampleValues: ["2024 Q1", "2025 Q4"], sampleValuesComplete: false, sortByColumn: null },
      { stableId: "d-04", id: "Date.Year", table: "Date", column: "Year", name: "Year", description: "Calendar year.", dataType: "number", orderable: true, isTime: true, sampleValues: ["2024", "2025"], sampleValuesComplete: true, sortByColumn: null },
      { stableId: "d-05", id: "Region.Region", table: "Region", column: "Region", name: "Region", description: "Sales region. This is the column row-level security filters on.", dataType: "string", orderable: false, isTime: false, sampleValues: REGIONS.map((r) => r.region), sampleValuesComplete: true, sortByColumn: null },
      { stableId: "d-06", id: "Region.Country", table: "Region", column: "Country", name: "Country", description: null, dataType: "string", orderable: false, isTime: false, sampleValues: [...new Set(REGIONS.map((r) => r.country))], sampleValuesComplete: true, sortByColumn: null },
      { stableId: "d-07", id: "Product.Category", table: "Product", column: "Category", name: "Category", description: "Beverage category.", dataType: "string", orderable: false, isTime: false, sampleValues: CATEGORIES, sampleValuesComplete: true, sortByColumn: null },
      { stableId: "d-08", id: "Channel.Channel", table: "Channel", column: "Channel", name: "Channel", description: "Route to market.", dataType: "string", orderable: false, isTime: false, sampleValues: CHANNELS, sampleValuesComplete: true, sortByColumn: null },
    ],
  });
}
