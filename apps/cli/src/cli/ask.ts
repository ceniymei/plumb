import { currentCatalog } from "../catalog.js";
import { writeFileSync, readFileSync } from "node:fs";
import { config, describeLlm, haveLlm, llmSetupHint } from "../config.js";
import { DEFAULT_CATALOG_PATH } from "@ceniy/plumb-spec";
import { createAdapter } from "../adapters.js";
import { answerQuestion } from "../pipeline.js";
import { validateSpec, formatErrors } from "@ceniy/plumb-spec";
import { compile } from "@ceniy/plumb-powerbi";
import { renderReport, renderValidationFailure } from "@ceniy/plumb-render";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";

/**
 * One question, one chart. The whole POC in a single command.
 *
 *   npm run ask -- "sales by region this year"
 *   npm run ask -- "..." --as a          run as a different fixture identity
 *   npm run ask -- --spec out/spec.json  skip generation, render a hand-written spec
 */

const args = parseArgs();

async function main(): Promise<void> {
  const catalog = currentCatalog(DEFAULT_CATALOG_PATH);

  const adapter = await createAdapter({ identity: args.values.get("as") ?? "b" });
  const outPath = args.values.get("out") ?? "out/report.html";

  console.log(dim(`  model    ${catalog.modelName} (${catalog.source})`));
  console.log(dim(`  data     ${adapter.mode} as ${adapter.identity}`));
  console.log(dim(`  llm      ${haveLlm() ? describeLlm() : "not configured"}`));

  // --spec renders a hand-written spec, which is how you separate "the renderer
  // is wrong" from "the generation is wrong".
  const specPath = args.values.get("spec");
  if (specPath) {
    const candidate: unknown = JSON.parse(readFileSync(specPath, "utf8"));
    const validation = validateSpec(candidate, catalog);
    if (!validation.ok) {
      heading("Validation failed");
      console.log(formatErrors(validation.errors));
      writeFileSync(outPath, renderValidationFailure("(hand-written spec)", validation.errors, candidate), "utf8");
      process.exitCode = 1;
      return;
    }
    const { plan, dax } = compile(validation.spec, catalog);
    const result = await adapter.run(plan);
    writeFileSync(outPath, await renderReport({ spec: validation.spec, catalog, result, limit: plan.limit }), "utf8");
    heading("Rendered");
    console.log(dim(dax));
    console.log(`  ${result.rows.length} row(s) -> ${bold(outPath)}`);
    return;
  }

  const question = args.positional.join(" ").trim();
  if (!question) {
    console.log('Usage: npm run ask -- "your question"');
    process.exitCode = 1;
    return;
  }

  if (!haveLlm()) {
    console.log(red("No language model is configured."));
    console.log(llmSetupHint());
    console.log("Or render a hand-written spec with --spec <file>.");
    process.exitCode = 1;
    return;
  }

  heading(question);
  const outcome = await answerQuestion({ question, catalog, adapter });

  switch (outcome.kind) {
    case "refusal":
      console.log(yellow(`  REFUSED  [${outcome.refusal.reason}]`));
      console.log(`  ${outcome.refusal.message}`);
      if (outcome.refusal.missing.length) console.log(dim(`  missing: ${outcome.refusal.missing.join(", ")}`));
      break;

    case "invalid":
      console.log(red("  BLOCKED by validation - no query was run"));
      console.log(formatErrors(outcome.errors));
      process.exitCode = 1;
      break;

    case "report":
      console.log(green(`  ${outcome.spec.chart} chart - ${outcome.result.rows.length} row(s)`));
      console.log(dim(`  ${JSON.stringify({ ...outcome.spec, sourceQuestion: undefined })}`));
      console.log("");
      console.log(dim(outcome.result.query.split("\n").map((l) => "  " + l).join("\n")));
      if (outcome.result.truncated) console.log(yellow("  Result was truncated - the report says so."));
      if (outcome.result.rows.length === 0) console.log(yellow("  Empty result - the report explains why rather than drawing a blank chart."));
      break;
  }

  writeFileSync(outPath, outcome.html, "utf8");
  console.log("");
  console.log(`  ${bold(outPath)}   ${dim(`generate ${outcome.timings.generateMs}ms, query ${outcome.timings.queryMs}ms, total ${outcome.timings.totalMs}ms`)}`);
  if (config.dataMode === "fixture") {
    console.log(dim("  (fixture data - the numbers are invented, the mechanics are not)"));
  }
}

main().catch(fail);
