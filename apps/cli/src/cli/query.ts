import { config as pbi } from "@ceniy/plumb-powerbi";
import { writeFileSync } from "node:fs";
import { acquireToken } from "@ceniy/plumb-powerbi";
import { executeQuery, PowerBIError } from "@ceniy/plumb-powerbi";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";
import { describeToken } from "./diagnose.js";

/**
 * Run one DAX query against the semantic model and print the rows.
 *
 * Every question about a real model — what tables exist, what a column actually
 * contains, why a measure returns blank — is one query away, and answering it
 * by editing the pipeline is slower and less honest than just asking.
 *
 *   npm run query -- 'EVALUATE INFO.VIEW.TABLES()'
 *   npm run query -- --info tables
 *   npm run query -- 'EVALUATE ...' --out out/rows.json
 */

const SHORTHANDS: Record<string, string> = {
  tables: "EVALUATE INFO.VIEW.TABLES()",
  columns: "EVALUATE INFO.VIEW.COLUMNS()",
  measures: "EVALUATE INFO.VIEW.MEASURES()",
  relationships: "EVALUATE INFO.VIEW.RELATIONSHIPS()",
};

const args = parseArgs();

async function main(): Promise<void> {
  const shorthand = args.values.get("info");
  const dax = shorthand ? SHORTHANDS[shorthand] : args.positional.join(" ").trim();

  if (!dax) {
    console.log("Usage:");
    console.log('  npm run query -- \'EVALUATE TOPN(10, VALUES(\x27Table\x27[Column]))\'');
    console.log(`  npm run query -- --info <${Object.keys(SHORTHANDS).join("|")}>`);
    process.exitCode = 1;
    return;
  }

  const token = await acquireToken(pbi.powerbi.scopes.dataset);

  heading(dax.length > 120 ? dax.slice(0, 117) + "..." : dax);
  console.log(dim(`  as ${token.account}`));

  let rows;
  try {
    const result = await executeQuery(token.accessToken, dax);
    rows = result.rows;
    console.log(dim(`  ${result.rows.length} row(s), ${result.elapsedMs} ms`));
  } catch (err) {
    if (err instanceof PowerBIError) {
      console.log(red(`  ${err.message} [${err.kind}]`));
      console.log(yellow(`  ${err.likelyCause}`));
      console.log(dim("  " + (err.body.trim() || "(empty body)").slice(0, 1000)));
      console.log("");
      describeToken(token.accessToken);
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  const out = args.values.get("out");
  if (out) {
    writeFileSync(out, JSON.stringify(rows, null, 2), "utf8");
    console.log(green(`  written to ${bold(out)}`));
  }

  printTable(rows, Number(args.values.get("limit") ?? 50));
}

/** Column-aligned so a 35-row metadata dump is actually readable. */
function printTable(rows: Array<Record<string, unknown>>, limit: number): void {
  if (rows.length === 0) {
    console.log(yellow("  no rows"));
    return;
  }

  const only = args.values.get("cols")?.split(",").map((c) => c.trim().toLowerCase());
  const allKeys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const keys = only
    ? allKeys.filter((k) => only.some((c) => k.replace(/^.*\[/, "").replace(/\]$/, "").toLowerCase() === c))
    : allKeys;

  const cell = (row: Record<string, unknown>, key: string): string => {
    const value = row[key];
    if (value === null || value === undefined) return "";
    const text = String(value).replace(/\s+/g, " ");
    return text.length > 40 ? text.slice(0, 37) + "..." : text;
  };

  const header = keys.map((k) => k.replace(/^.*\[/, "").replace(/\]$/, ""));
  const widths = keys.map((key, i) =>
    Math.max(header[i]!.length, ...rows.slice(0, limit).map((r) => cell(r, key).length)),
  );

  console.log("");
  console.log("  " + header.map((h, i) => h.padEnd(widths[i]!)).join("  "));
  console.log("  " + widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of rows.slice(0, limit)) {
    console.log("  " + keys.map((k, i) => cell(row, k).padEnd(widths[i]!)).join("  "));
  }
  if (rows.length > limit) console.log(dim(`  ... ${rows.length - limit} more (raise with --limit)`));
}

main().catch(fail);
