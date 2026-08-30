import { currentCatalog } from "../catalog.js";
import { writeFileSync, readFileSync } from "node:fs";
import { describeLlm, haveLlm, llmSetupHint, resolveDataMode } from "../config.js";
import { DEFAULT_CATALOG_PATH } from "@ceniy/plumb-spec";
import { createAdapter } from "../adapters.js";
import { answerWithReport } from "../pipeline.js";
import { validateReport, bindSpec } from "@ceniy/plumb-spec";
import { executeReport } from "@ceniy/plumb-spec";
import { renderReportPage } from "@ceniy/plumb-render";
import { formatErrors } from "@ceniy/plumb-spec";
import type { Catalog, ReportDoc } from "@ceniy/plumb-spec";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";

/**
 * One question, one report — several views that answer it together.
 *
 *   npm run report -- "how is the bike business doing in Europe"
 *   npm run report -- --spec examples/report.json
 */

const args = parseArgs();

async function main(): Promise<void> {
  const catalogPath = args.values.get("catalog") ?? DEFAULT_CATALOG_PATH;
  const catalog = currentCatalog(catalogPath);
  const adapter = await createAdapter({ identity: args.values.get("as") ?? "b" });
  const outPath = args.values.get("out") ?? "out/report-page.html";
  const saveAs = args.values.get("save");

  console.log(dim(`  model    ${catalog.modelName} (${catalog.source})`));
  console.log(dim(`  data     ${resolveDataMode()} as ${adapter.identity}`));

  // A hand-written report separates "the layout is wrong" from "the generation
  // is wrong", which are otherwise very easy to confuse.
  const specPath = args.values.get("spec");
  if (specPath) {
    const candidate: unknown = JSON.parse(readFileSync(specPath, "utf8"));
    const validation = validateReport(candidate, catalog);
    if (!validation.ok) {
      heading("Validation failed");
      console.log(formatErrors(validation.errors));
      process.exitCode = 1;
      return;
    }
    const results = await executeReport({ report: validation.report, catalog, adapter });
    writeFileSync(outPath, await renderReportPage({ report: validation.report, catalog, results }), "utf8");
    summarise(results.blocks.length, results.queriesIssued, results.elapsedMs, outPath);
    if (saveAs) await save(saveAs, validation.report, catalog);
    return;
  }

  const question = args.positional.join(" ").trim();
  if (!question) {
    console.log('Usage: npm run report -- "your question"');
    console.log(dim("       npm run report -- --spec <file>   render a hand-written report"));
    console.log(dim("       npm run report -- \"...\" --save <id>  keep it, to be served live"));
    process.exitCode = 1;
    return;
  }

  if (!haveLlm()) {
    console.log(red("No language model is configured."));
    console.log(llmSetupHint());
    process.exitCode = 1;
    return;
  }

  console.log(dim(`  llm      ${describeLlm()}`));
  heading(question);

  const outcome = await answerWithReport({ question, catalog, adapter });

  switch (outcome.kind) {
    case "refusal":
      console.log(yellow(`  REFUSED  [${outcome.refusal.reason}]`));
      console.log(`  ${outcome.refusal.message}`);
      break;

    case "invalid":
      console.log(red("  BLOCKED by validation - no query was run"));
      console.log(formatErrors(outcome.errors));
      process.exitCode = 1;
      break;

    case "report": {
      console.log(green(`  "${outcome.report.title}"`));
      if (outcome.report.subtitle) console.log(dim(`  ${outcome.report.subtitle}`));
      if (outcome.report.filters.length > 0) {
        const scope = outcome.report.filters
          .map((f) => `${f.field} ${f.op} ${Array.isArray(f.value) ? f.value.join("|") : f.value}`)
          .join("; ");
        console.log(dim(`  page scope: ${scope}`));
      }
      console.log("");
      for (const entry of outcome.results.blocks) {
        const shape =
          entry.block.type === "chart"
            ? `${entry.block.chart} by ${entry.block.groupBy.join(", ")}`
            : entry.block.type === "table"
              ? `table by ${entry.block.groupBy.join(", ") || "(none)"}`
              : "kpi";
        const status = entry.error
          ? red("error")
          : entry.result.rows.length === 0
            ? yellow("empty")
            : green(`${entry.result.rows.length} row(s)`);
        const reuse = entry.shared ? dim(" (reused query)") : "";
        console.log(`    ${entry.block.width.padEnd(5)} ${entry.block.title}`);
        console.log(dim(`          ${shape} · ${entry.block.measures.join(", ")} · `) + status + reuse);
      }
      break;
    }
  }

  writeFileSync(outPath, outcome.html, "utf8");
  if (saveAs && outcome.kind === "report") await save(saveAs, outcome.report, catalog);
  console.log("");
  if (outcome.kind === "report") {
    summarise(outcome.results.blocks.length, outcome.results.queriesIssued, outcome.results.elapsedMs, outPath);
    console.log(dim(`  generate ${outcome.timings.generateMs}ms, data ${outcome.timings.queryMs}ms, total ${outcome.timings.totalMs}ms`));
  } else {
    console.log(`  ${bold(outPath)}`);
  }
}


/**
 * Stores the report together with the stable id of everything it references, so
 * reopening it resolves by identity rather than by name. A save that cannot
 * promise that says so, here, rather than failing obscurely later.
 */
async function save(id: string, report: ReportDoc, catalog: Catalog): Promise<void> {
  const { saveReport } = await import("@ceniy/plumb-server/store");
  const bound = bindSpec(report, catalog, new Date().toISOString());
  const path = saveReport(id, bound);

  console.log("");
  console.log(`  saved as ${bold(id)} -> ${path}`);
  if (bound.fullyBound) {
    console.log(dim(`  ${bound.bindings.length} reference(s) bound to stable ids; a rename in the model will be followed.`));
  } else {
    const weak = bound.bindings.filter((b) => !b.stableId).map((b) => b.id);
    console.log(yellow(`  ${weak.join(", ")} had no stable id, so ${weak.length === 1 ? "it" : "they"} can only be matched by name.`));
    console.log(yellow("  Renaming any of them in the model will break this report."));
  }
  console.log(dim(`  npm run serve   then open /report/${id}`));
}

function summarise(blocks: number, queries: number, elapsedMs: number, outPath: string): void {
  console.log(
    `  ${blocks} view(s), ${queries} quer${queries === 1 ? "y" : "ies"} in ${elapsedMs}ms -> ${bold(outPath)}`,
  );
}

main().catch(fail);
