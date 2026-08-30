import { config as pbi } from "@ceniy/plumb-powerbi";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolveDataMode } from "../config.js";
import { acquireToken, decodeTokenClaims, signOutAll } from "@ceniy/plumb-powerbi";
import { executeQuery, PowerBIError } from "@ceniy/plumb-powerbi";
import { FixtureAdapter } from "@ceniy/plumb-spec/fixture";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { compile } from "@ceniy/plumb-powerbi";
import { ReportSpecSchema } from "@ceniy/plumb-spec";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";
import { describeToken, explain401 } from "./diagnose.js";

/**
 * Phase 1 — prove access.
 *
 * This runs before anything else because it is the step that can kill the
 * project, and it insists on being explicit about which account it ran as.
 *
 *   npm run verify:access -- --label b
 *   npm run verify:access -- --signout
 *   npm run verify:access -- --compare out/access-a.json out/access-b.json
 */

const args = parseArgs();

async function main(): Promise<void> {
  if (args.flags.has("signout")) {
    await signOutAll();
    console.log(green("Signed out. The next run will prompt for an account."));
    return;
  }

  const compare = args.values.get("compare");
  if (compare) {
    compareRuns(compare, args.positional[args.positional.length - 1] ?? "");
    return;
  }

  if (resolveDataMode() === "fixture") {
    await fixtureRehearsal();
    return;
  }

  await liveCheck();
}

/**
 * With no tenant wired up yet, show what a passing 1.3 looks like against the
 * fixture model — so the shape of the evidence is agreed before the real run.
 */
async function fixtureRehearsal(): Promise<void> {
  heading("Fixture mode - no Power BI tenant configured");
  console.log(dim("A rehearsal of 1.3, not evidence. The real check needs DATA_MODE=live."));

  const catalog = buildFixtureCatalog();
  const spec = ReportSpecSchema.parse({
    specVersion: "0.1",
    chart: "table",
    measures: ["Total Sales"],
    groupBy: ["Region.Region"],
    filters: [],
    sourceQuestion: "Total sales by region",
  });
  const { plan } = compile(spec, catalog);

  for (const key of ["a", "b", "c"]) {
    const adapter = new FixtureAdapter(key);
    const result = await adapter.run(plan);
    heading(adapter.label);
    for (const row of result.rows) {
      const region = String(row["Region.Region"]).padEnd(18);
      console.log(`  ${region}${Number(row["Total Sales"]).toLocaleString("en-US")}`);
    }
  }

  console.log("");
  console.log(yellow("Account A sees every region; B and C each see one."));
  console.log("That difference is exactly what 1.3 has to reproduce against the real model.");
}

async function liveCheck(): Promise<void> {
  const label = args.values.get("label") ?? "unlabelled";

  heading("1.1  Acquire a delegated token");
  const source = pbi.powerbi.accessToken ? "PBI_ACCESS_TOKEN (supplied)" : "device code sign-in";
  console.log(dim(`  via       ${source}`));

  const token = await acquireToken(pbi.powerbi.scopes.dataset);
  const claims = decodeTokenClaims(token.accessToken);

  const upn = String(claims["upn"] ?? claims["unique_name"] ?? claims["preferred_username"] ?? token.account);
  const scp = String(claims["scp"] ?? "");

  console.log(`  account   ${bold(upn)}`);
  console.log(`  scp       ${scp || dim("(none)")}`);
  console.log(`  expires   ${token.expiresOn?.toISOString() ?? "unknown"}`);

  if (scp.includes("Dataset.Read.All") || scp.includes("Dataset.ReadWrite.All")) {
    console.log(green("  A dataset read scope is present."));
  } else {
    console.log(yellow("  No Dataset.Read.All in scp. The query below will tell you whether it actually matters."));
  }

  heading("1.2  executeQueries against the semantic model");
  console.log(dim(`  workspace ${pbi.powerbi.workspaceId}`));
  console.log(dim(`  dataset   ${pbi.powerbi.datasetId}`));

  const probe = args.values.get("query") ?? 'EVALUATE ROW("probe", 1)';
  console.log(dim(`  query     ${probe}`));

  let rows: unknown[] = [];
  try {
    const result = await executeQuery(token.accessToken, probe);
    rows = result.rows;
    console.log(green(`  200 - ${result.rows.length} row(s) - ${result.elapsedMs} ms`));
    console.log(dim("  " + JSON.stringify(result.rows.slice(0, 5))));
  } catch (err) {
    if (err instanceof PowerBIError) {
      console.log(red(`  ${err.message}  [${err.kind}]`));
      console.log(yellow(`  Likely cause: ${err.likelyCause}`));
      console.log(dim("  " + (err.body.trim() || "(empty body)").slice(0, 800)));
      console.log("");
      describeToken(token.accessToken);
      await narrowDown(token.accessToken);
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  heading("1.3  Record this run so it can be compared with the other account");
  const path = `out/access-${label}.json`;
  writeFileSync(
    path,
    JSON.stringify({ label, account: upn, scp, query: probe, rows, at: new Date().toISOString() }, null, 2),
    "utf8",
  );
  console.log(`  written to ${bold(path)}`);
  console.log("");
  console.log("  Next: " + bold("npm run verify:access -- --signout"));
  console.log("  sign in as the other account with a different --label, then compare.");
  console.log("");
  console.log(dim("  Use --query with a real table for a meaningful comparison, e.g."));
  console.log(dim("  npm run verify:access -- --label b --query \"EVALUATE VALUES('Region'[Region])\""));

  heading("1.4  Record by hand");
  console.log("  Account B's license type (Free / Pro / PPU) and the capacity SKU.");
  console.log(dim("  The API does not report these, and they are the licensing answer the review needs."));
}

/**
 * When executeQueries fails, the question is always the same: is the token bad,
 * or is this endpoint specifically closed?
 *
 * The probe has to need the *same scope* as executeQueries, or it answers a
 * different question. Listing workspaces does not — it needs Workspace.Read.All
 * — so an app granted only Dataset.Read.All fails it for reasons that have
 * nothing to do with the fault being diagnosed. Get Dataset In Group is the
 * right probe: same Dataset.Read.All, same workspace, same model, no query.
 */
async function narrowDown(accessToken: string): Promise<void> {
  heading("Narrowing it down");

  const url = `${pbi.powerbi.apiBase}/groups/${pbi.powerbi.workspaceId}/datasets/${pbi.powerbi.datasetId}`;
  console.log(dim(`  GET ${url}`));

  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  } catch (err) {
    console.log(red(`  Could not be reached: ${String(err)}`));
    return;
  }

  const body = await res.text();

  if (res.ok) {
    const dataset = JSON.parse(body) as { name?: string };
    console.log(green(`  200 - the semantic model "${dataset.name ?? "?"}" is readable with this token.`));
    console.log("");
    console.log("  So the token, the ids and Read access are all fine, and the failure is");
    console.log("  specific to running queries. Two things left:");
    console.log("");
    console.log("   1. " + bold("Build permission on the semantic model.") + " Read is not enough to query it.");
    console.log("      In Fabric: the semantic model -> Manage permissions -> add Build.");
    console.log("   2. " + bold("The tenant setting") + " 'Dataset Execute Queries REST API'.");
    console.log("      Admin portal -> Tenant settings -> Integration settings.");
    return;
  }

  if (res.status === 401 || res.status === 403) {
    explain401(res, body, accessToken, "Dataset.Read.All");
    return;
  }

  if (res.status === 404) {
    console.log(red("  404 - no such workspace/model pair for this account."));
    console.log("  Either the ids are wrong, or this account cannot see the model at all.");
    console.log(dim(`  workspace ${pbi.powerbi.workspaceId}`));
    console.log(dim(`  dataset   ${pbi.powerbi.datasetId}`));
    return;
  }

  console.log(red(`  ${res.status}`));
  console.log(dim("  " + body.slice(0, 400)));
}

function compareRuns(pathA: string, pathB: string): void {
  for (const p of [pathA, pathB]) {
    if (!p || !existsSync(p)) {
      console.log(red(`Missing file: ${p || "(second path not given)"}`));
      console.log(dim("Usage: npm run verify:access -- --compare out/access-a.json out/access-b.json"));
      process.exitCode = 1;
      return;
    }
  }

  const a = JSON.parse(readFileSync(pathA, "utf8")) as { account: string; rows: unknown[]; query: string };
  const b = JSON.parse(readFileSync(pathB, "utf8")) as { account: string; rows: unknown[]; query: string };

  heading("1.3  Do the two accounts see different data?");
  console.log(`  ${a.account}: ${a.rows.length} row(s)`);
  console.log(`  ${b.account}: ${b.rows.length} row(s)`);

  if (a.query !== b.query) {
    console.log(red("  The two runs used different queries. Re-run both with the same --query."));
    process.exitCode = 1;
    return;
  }

  console.log("");
  if (JSON.stringify(a.rows) === JSON.stringify(b.rows)) {
    console.log(red("  FAIL - identical results."));
    console.log(yellow("  Either the read-only account holds more than Build somewhere, or the RLS role is not applied."));
    console.log(yellow("  Everything downstream is meaningless until this differs. Fix it before Phase 2."));
    process.exitCode = 1;
  } else {
    console.log(green("  PASS - the results differ."));
    console.log("  Now check by eye that the read-only account's rows match its role, not merely that they differ.");
  }
}

main().catch(fail);
