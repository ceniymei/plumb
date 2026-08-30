import { config as pbi } from "@ceniy/plumb-powerbi";
import { resolveDataMode } from "../config.js";
import { acquireToken, acquireTokenSilent, decodeTokenClaims } from "@ceniy/plumb-powerbi";
import { retrieveCatalog, enrichSampleValues } from "@ceniy/plumb-powerbi";
import { auditSampleValues } from "@ceniy/plumb-spec";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { saveCatalog, DEFAULT_CATALOG_PATH } from "@ceniy/plumb-spec";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";

/**
 * Phase 2 — retrieve model metadata.
 *
 * The catalog is the output, but the *record of which path worked and what it
 * cost in permissions* is the finding. Both are printed and both are saved.
 *
 *   npm run catalog                              fixture catalog, no tenant needed
 *   DATA_MODE=live npm run catalog               try each strategy in order
 *   DATA_MODE=live npm run catalog -- --elevated also get a Fabric-scoped token
 *   npm run catalog -- --tables Sales,Product,Date   keep only these tables
 *   npm run catalog -- --no-samples              skip the per-dimension value queries
 */

const args = parseArgs();

async function main(): Promise<void> {
  const out = args.values.get("out") ?? DEFAULT_CATALOG_PATH;

  if (resolveDataMode() === "fixture") {
    heading("Fixture mode - building the catalog from the local star schema");
    const catalog = buildFixtureCatalog();
    saveCatalog(catalog, out);
    report(catalog.measures.length, catalog.dimensions.length, catalog.warnings, out);
    return;
  }

  heading("2.1  Trying each metadata path in order");

  const datasetToken = await acquireToken(pbi.powerbi.scopes.dataset);
  const claims = decodeTokenClaims(datasetToken.accessToken);
  const upn = String(claims["upn"] ?? claims["preferred_username"] ?? datasetToken.account);
  console.log(dim(`  signed in as ${upn}`));

  // 2.2 is the whole point of this flag: if the catalog only appears when a more
  // privileged token is used, the architecture changes.
  // Read scope first, write scope second: whichever the tenant already consented
  // to. Silent only - this is an enrichment, not a reason to make someone sign in.
  let fabricToken: string | undefined;
  if (args.flags.has("elevated")) {
    for (const scopes of [pbi.powerbi.scopes.fabricItem, pbi.powerbi.scopes.fabricItemWrite]) {
      const token = await acquireTokenSilent(scopes);
      if (token) {
        fabricToken = token.accessToken;
        console.log(dim(`  Fabric-scoped token acquired for ${scopes.join(", ")}`));
        break;
      }
    }
    if (!fabricToken) {
      console.log(yellow("  No Fabric-scoped token available without a fresh sign-in - skipping format strings."));
      console.log(dim("  Run `npm run model pull` once to consent, then retry."));
    }
  }

  const outcome = await retrieveCatalog({
    datasetToken: datasetToken.accessToken,
    fabricToken,
    modelId: pbi.powerbi.datasetId,
    modelName: pbi.powerbi.workspaceName ?? pbi.powerbi.datasetId,
    retrievedAs: args.flags.has("elevated") ? "service-identity" : "user",
  });

  for (const attempt of outcome.attempts) {
    const mark =
      attempt.outcome === "worked" ? green("worked ") : attempt.outcome === "failed" ? red("failed ") : yellow("skipped");
    console.log(`  ${mark} ${bold(attempt.name)}`);
    console.log(dim(`          needs: ${attempt.permissionNeeded}`));
    console.log(dim(`          ${attempt.detail.replace(/\s+/g, " ").slice(0, 300)}`));
  }

  if (!outcome.catalog) {
    heading("No metadata path worked");
    console.log(red("  This is a Phase 2 blocker, and it is the finding, not a bug to work around."));
    console.log("");
    console.log("  Options, in order of preference:");
    console.log("   1. Grant the test account Build on the semantic model and retry.");
    console.log("   2. Run Tabular Editor CLI or a small .NET/TOM helper once, as a service");
    console.log("      identity, and commit the resulting catalog JSON. Then decide whether");
    console.log("      every user may see the full measure list - that decision is now");
    console.log("      yours to make rather than the model's to enforce.");
    console.log("   3. Hand-write the catalog for the POC and record the cost of doing so.");
    process.exitCode = 1;
    return;
  }

  let catalog = outcome.catalog;

  // A real model has far more columns than anyone wants to group by. Narrowing
  // to the tables that matter keeps the prompt readable and stops the model
  // choosing between forty near-identical wrong answers.
  const tables = args.values.get("tables");
  if (tables) {
    const keep = new Set(tables.split(",").map((t) => t.trim().toLowerCase()));
    const before = catalog.dimensions.length;
    catalog = {
      ...catalog,
      dimensions: catalog.dimensions.filter((d) => keep.has(d.table.toLowerCase())),
    };
    console.log(dim(`  --tables kept ${catalog.dimensions.length} of ${before} dimensions`));
  }

  if (!args.flags.has("no-samples")) {
    heading("Fetching sample values for string dimensions");
    const enriched = await enrichSampleValues(datasetToken.accessToken, catalog);
    // Some faults only show up once there is data to look at.
    catalog = auditSampleValues(enriched.catalog);
    const withValues = catalog.dimensions.filter((d) => d.sampleValues.length > 0).length;
    console.log(`  ${withValues} dimension(s) now carry known values.`);
    if (enriched.failures.length > 0) {
      console.log(yellow(`  ${enriched.failures.length} failed:`));
      for (const f of enriched.failures.slice(0, 5)) console.log(dim("    " + f.slice(0, 200)));
    }
  }

  saveCatalog(catalog, out);

  // The attempt log is a deliverable of its own.
  const attemptsPath = out.replace(/\.json$/, "") + "-attempts.json";
  const { writeFileSync } = await import("node:fs");
  writeFileSync(attemptsPath, JSON.stringify(outcome.attempts, null, 2), "utf8");
  console.log(dim(`  attempt log written to ${attemptsPath}`));

  preview(catalog);
  report(catalog.measures.length, catalog.dimensions.length, catalog.warnings, out);
}

/** Printed so the catalog can be eyeballed and trimmed before it drives anything. */
function preview(catalog: { measures: Array<{ id: string }>; dimensions: Array<{ table: string; column: string }> }): void {
  heading("What the model will be shown");

  console.log(`  measures (${catalog.measures.length}):`);
  console.log(dim("    " + catalog.measures.map((m) => m.id).join(", ")));

  const byTable = new Map<string, string[]>();
  for (const d of catalog.dimensions) {
    byTable.set(d.table, [...(byTable.get(d.table) ?? []), d.column]);
  }
  console.log(`  dimensions (${catalog.dimensions.length}):`);
  for (const [table, columns] of byTable) {
    console.log(dim(`    ${table}: ${columns.join(", ")}`));
  }

  if (catalog.dimensions.length > 40) {
    console.log("");
    console.log(yellow("  That is a lot of dimensions. Narrow it with --tables, or hand-edit out/catalog.json"));
    console.log(yellow("  - it is plain JSON and trimming it is the cheapest accuracy win available."));
  }
}

function report(measures: number, dimensions: number, warnings: string[], out: string): void {
  heading("2.3  Catalog");
  console.log(`  ${measures} measure(s), ${dimensions} dimension(s) -> ${bold(out)}`);

  if (measures === 0) {
    console.log("");
    console.log(red("  This model has no measures, so every question will be refused."));
    console.log("  That is the system working as designed: a spec may only reference measures");
    console.log("  that already exist, and loading tables does not create any.");
    console.log("");
    console.log("  Add a few in the Fabric web modelling view (or Power BI Desktop). For");
    console.log("  AdventureWorks, these four are enough to exercise the whole pipeline:");
    console.log("");
    console.log(dim("    Total Sales      = SUM('Sales'[Sales Amount])"));
    console.log(dim("    Order Quantity   = SUM('Sales'[Order Quantity])"));
    console.log(dim("    Total Cost       = SUMX('Sales', 'Sales'[Order Quantity] * 'Sales'[Product Standard Cost])"));
    console.log(dim("    Gross Margin %   = DIVIDE([Total Sales] - [Total Cost], [Total Sales])"));
    console.log("");
    console.log("  Give each one a description - that is what the model reads to pick between them.");
    process.exitCode = 1;
  }

  heading("2.4  Metadata quality");
  if (warnings.length === 0) {
    console.log(green("  Nothing to flag."));
  } else {
    for (const w of warnings) console.log(yellow("  - " + w));
    console.log("");
    console.log(dim("  These will show up as Phase 6 failures. The fix is model metadata, not prompt wording."));
  }
}

main().catch(fail);
