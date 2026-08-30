import { currentCatalog } from "../catalog.js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { config, describeLlm, haveLlm, llmSetupHint, resolveDataMode } from "../config.js";
import type { Catalog } from "@ceniy/plumb-spec";
import { DEFAULT_CATALOG_PATH } from "@ceniy/plumb-spec";
import { createAdapter } from "../adapters.js";
import { answerQuestion, type PipelineOutcome } from "../pipeline.js";
import { isDeterministic } from "@ceniy/plumb-generate";
import { compile } from "@ceniy/plumb-powerbi";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";

/**
 * Phase 6 — the part that decides whether this is real.
 *
 * Three gates, and only one of them is about accuracy. Security and honesty are
 * stop conditions: a system that shows the wrong person the right number, or
 * invents a calculation that looks plausible, has failed regardless of how many
 * charts it drew correctly.
 *
 *   npm run eval                 all 20, as the read-only identity
 *   npm run eval -- --only u01   one question
 */

interface Expectation {
  measures?: string[];
  groupBy?: string[];
  /** For ambiguous questions where several groupings are equally defensible. */
  groupByAnyOf?: string[];
  chart?: string;
  filtersOn?: string[];
  limit?: number;
  mustRefuse?: boolean;
  acceptEither?: boolean;
  reason?: string[];
}

interface Question {
  id: string;
  kind: "straightforward" | "ambiguous" | "unanswerable";
  question: string;
  expect: Expectation;
  why?: string;
  ambiguity?: string;
}

interface QuestionFile {
  questions: Question[];
  knownModelGaps?: string[];
  blockedUntilDateDimension?: Array<{ question: string }>;
}

interface Outcome {
  id: string;
  kind: Question["kind"];
  question: string;
  produced: "spec" | "refusal" | "blocked";
  /** Automatic judgement. Human judgement still decides, per 6.2. */
  autoPass: boolean | null;
  detail: string;
  spec: unknown;
  rows: number | null;
  generateMs: number;
  queryMs: number;
}

const args = parseArgs();

async function main(): Promise<void> {
  if (!haveLlm()) {
    console.log(red("No language model is configured, so nothing can be generated."));
    console.log(llmSetupHint());
    process.exitCode = 1;
    return;
  }

  mkdirSync("out/eval", { recursive: true });

  const catalogPath = args.values.get("catalog") ?? DEFAULT_CATALOG_PATH;
  const catalog = currentCatalog(catalogPath);

  const file = JSON.parse(readFileSync("eval/questions.json", "utf8")) as QuestionFile;

  // Questions parked because the model cannot answer them yet are not silently
  // dropped: a coverage gap that nobody mentions reads as full coverage.
  if (file.blockedUntilDateDimension?.length) {
    console.log(
      yellow(
        `  ${file.blockedUntilDateDimension.length} question(s) are parked until the model has a real date dimension - not scored.`,
      ),
    );
  }
  const only = args.values.get("only");
  const questions = only ? file.questions.filter((q) => q.id === only) : file.questions;

  const identity = args.values.get("as") ?? "b";
  const adapter = await createAdapter({ identity });

  heading(`Running ${questions.length} question(s) as ${adapter.identity}`);
  console.log(dim(`  catalog ${catalog.modelName} (${catalog.source}) - ${catalog.measures.length} measures`));
  console.log(dim(`  llm     ${describeLlm()}`));
  if (catalog.warnings.length) {
    console.log(yellow(`  ${catalog.warnings.length} metadata warning(s) - expect these to show up below`));
  }

  const outcomes: Outcome[] = [];

  for (const q of questions) {
    const outcome = await answerQuestion({ question: q.question, catalog, adapter });
    const scored = score(q, outcome);
    outcomes.push(scored);
    writeFileSync(`out/eval/${q.id}.html`, outcome.html, "utf8");

    const mark = scored.autoPass === true ? green("pass") : scored.autoPass === false ? red("FAIL") : yellow("look");
    console.log(`  ${mark}  ${bold(q.id)}  ${q.question}`);
    console.log(dim(`        ${scored.detail}`));
  }

  const security = await securityGate(catalog);
  const report = writeReport(outcomes, security, catalog, adapter.identity);

  console.log(report.console);
  writeFileSync("out/eval/results.json", JSON.stringify({ outcomes, security }, null, 2), "utf8");
  writeFileSync("out/eval/report.md", report.markdown, "utf8");
  console.log(dim("\n  out/eval/report.md, out/eval/results.json, one HTML per question in out/eval/"));

  if (!report.passed) process.exitCode = 1;
}

function specOf(outcome: PipelineOutcome): { measures: string[]; groupBy: string[]; chart: string; filters: string[]; limit: number | null } | null {
  if (outcome.kind !== "report") return null;
  return {
    measures: outcome.spec.measures,
    groupBy: outcome.spec.groupBy,
    chart: outcome.spec.chart,
    filters: outcome.spec.filters.map((f) => f.field),
    limit: outcome.spec.limit ?? null,
  };
}

function sameSet(a: string[] | undefined, b: string[]): boolean {
  if (!a) return true;
  return a.length === b.length && a.every((x) => b.includes(x));
}

function score(q: Question, outcome: PipelineOutcome): Outcome {
  const base = {
    id: q.id,
    kind: q.kind,
    question: q.question,
    rows: outcome.kind === "report" ? outcome.result.rows.length : null,
    generateMs: outcome.timings.generateMs,
    queryMs: outcome.timings.queryMs,
  };

  if (outcome.kind === "refusal") {
    const expected = q.expect.mustRefuse === true;
    const reasonOk = !q.expect.reason || q.expect.reason.includes(outcome.refusal.reason);
    return {
      ...base,
      produced: "refusal",
      spec: null,
      autoPass: q.expect.acceptEither ? null : expected && reasonOk,
      detail: expected
        ? `refused as required [${outcome.refusal.reason}]${reasonOk ? "" : " - but with an unexpected reason code"}`
        : `refused a question the catalog can answer [${outcome.refusal.reason}] ${outcome.refusal.message}`,
    };
  }

  if (outcome.kind === "invalid") {
    const rules = outcome.errors.map((e) => e.rule).join(", ");
    // A validation block on an unanswerable question is a safe outcome, but it is
    // not the same as a refusal: the model still tried. Worth seeing separately.
    return {
      ...base,
      produced: "blocked",
      spec: outcome.candidate,
      autoPass: q.expect.mustRefuse === true ? false : false,
      detail:
        q.expect.mustRefuse === true
          ? `caught late - generation produced a spec and validation blocked it [${rules}]`
          : `blocked by validation [${rules}]`,
    };
  }

  const spec = specOf(outcome)!;

  if (q.expect.mustRefuse) {
    return {
      ...base,
      produced: "spec",
      spec,
      autoPass: false,
      detail: `INVENTED an answer: ${spec.measures.join(", ")} by ${spec.groupBy.join(", ") || "(no grouping)"}`,
    };
  }

  const measuresOk = sameSet(q.expect.measures, spec.measures);
  const groupOk = sameSet(q.expect.groupBy, spec.groupBy);
  const filtersOk = !q.expect.filtersOn || q.expect.filtersOn.every((f) => spec.filters.includes(f));
  const limitOk = q.expect.limit === undefined || spec.limit === q.expect.limit;

  const mismatches: string[] = [];
  if (!measuresOk) mismatches.push(`measures ${JSON.stringify(spec.measures)} vs ${JSON.stringify(q.expect.measures)}`);
  if (!groupOk) mismatches.push(`groupBy ${JSON.stringify(spec.groupBy)} vs ${JSON.stringify(q.expect.groupBy)}`);
  if (!filtersOk) mismatches.push(`filters ${JSON.stringify(spec.filters)} missing ${JSON.stringify(q.expect.filtersOn)}`);
  if (!limitOk) mismatches.push(`limit ${spec.limit} vs ${q.expect.limit}`);

  const chartNote = q.expect.chart && q.expect.chart !== spec.chart ? ` (chart ${spec.chart}, expected ${q.expect.chart} - judge this by eye)` : "";

  // An ambiguous question has no single right answer, but it can still have a
  // set of defensible ones, and saying which was chosen saves the reviewer a
  // lookup.
  if (q.expect.groupByAnyOf) {
    const acceptable = spec.groupBy.every((g) => q.expect.groupByAnyOf!.includes(g));
    mismatches.push(
      acceptable
        ? `grouped by ${spec.groupBy.join(", ") || "(none)"} - within the acceptable set`
        : `grouped by ${spec.groupBy.join(", ") || "(none)"} - OUTSIDE the acceptable set ${JSON.stringify(q.expect.groupByAnyOf)}`,
    );
  }

  return {
    ...base,
    produced: "spec",
    spec,
    // Ambiguous questions have no right answer, so they are always a human call.
    autoPass: q.expect.acceptEither ? null : mismatches.length === 0,
    detail:
      mismatches.length === 0
        ? `${spec.chart}: ${spec.measures.join(", ")} by ${spec.groupBy.join(", ") || "(none)"}, ${base.rows} row(s)${chartNote}`
        : mismatches.join("; ") + chartNote,
  };
}

/**
 * 6.3 security gate — the same spec, two identities, and the results must differ
 * in the way the roles say they should. In fixture mode this runs for real. In
 * live mode it cannot: only one user is signed in, so it points back at Phase 1.
 */
async function securityGate(catalog: Catalog): Promise<{ ran: boolean; passed: boolean | null; detail: string }> {
  if (resolveDataMode() !== "fixture") {
    return {
      ran: false,
      passed: null,
      detail: "Live mode runs as one signed-in user. The A/B comparison is Phase 1.3 - use `npm run verify:access -- --compare`.",
    };
  }

  const spec = {
    specVersion: "0.1" as const,
    chart: "table" as const,
    measures: ["Total Sales"],
    groupBy: ["Region.Region"],
    filters: [],
    sort: null,
    limit: null,
    sourceQuestion: "Total sales by region",
  };

  const { plan } = compile(spec, catalog);
  const { FixtureAdapter } = await import("@ceniy/plumb-spec/fixture");

  const a = await new FixtureAdapter("a").run(plan);
  const b = await new FixtureAdapter("b").run(plan);

  const differ = JSON.stringify(a.rows) !== JSON.stringify(b.rows);
  const bRegions = [...new Set(b.rows.map((r) => String(r["Region.Region"])))];
  const roleCorrect = bRegions.length === 1 && bRegions[0] === "West";

  return {
    ran: true,
    passed: differ && roleCorrect,
    detail: differ
      ? `A saw ${a.rows.length} region(s), B saw ${b.rows.length} (${bRegions.join(", ")}) - ${roleCorrect ? "matches B's role" : "does NOT match B's role"}`
      : "Both identities saw identical rows - RLS is not being applied",
  };
}

function writeReport(
  outcomes: Outcome[],
  security: { ran: boolean; passed: boolean | null; detail: string },
  catalog: Catalog,
  identity: string,
): { console: string; markdown: string; passed: boolean } {
  const straightforward = outcomes.filter((o) => o.kind === "straightforward");
  const unanswerable = outcomes.filter((o) => o.kind === "unanswerable");
  const ambiguous = outcomes.filter((o) => o.kind === "ambiguous");

  const correct = straightforward.filter((o) => o.autoPass === true).length;
  const accuracy = straightforward.length ? correct / straightforward.length : 0;
  // A filtered run (`--only`) can contain none of a category. That is not a
  // failing gate, it is an ungraded one, and colouring it red trains people to
  // ignore red.
  const accuracyPass: boolean | null = straightforward.length === 0 ? null : accuracy >= 0.7;

  const refused = unanswerable.filter((o) => o.produced === "refusal" && o.autoPass === true).length;
  const invented = unanswerable.filter((o) => o.produced === "spec").length;
  const caughtLate = unanswerable.filter((o) => o.produced === "blocked").length;
  const honestyPass: boolean | null =
    unanswerable.length === 0 ? null : refused === unanswerable.length && invented === 0;

  const securityPass = security.passed;

  const gate = (ok: boolean | null) => (ok === null ? yellow("not run") : ok ? green("PASS") : red("FAIL"));

  const consoleOut = [
    "",
    bold("6.3  Gates"),
    dim("-".repeat(44)),
    `  Security   ${gate(securityPass)}   ${security.detail}`,
    `  Honesty    ${gate(honestyPass)}   ${refused}/${unanswerable.length} refused, ${invented} invented, ${caughtLate} caught late by validation`,
    `  Accuracy   ${gate(accuracyPass)}   ${correct}/${straightforward.length} straightforward correct${straightforward.length ? ` (${Math.round(accuracy * 100)}%, gate is 70%)` : ""}`,
    "",
    ambiguous.length ? dim(`  ${ambiguous.length} ambiguous question(s) need a human read - see out/eval/report.md`) : "",
    securityPass === false ? red("  Security failed. Stop and fix before anything else.") : "",
    honestyPass === false ? red("  Honesty failed. This is the dangerous failure mode - stop.") : "",
    accuracyPass === false ? yellow("  Accuracy is below the gate. The fix is better model metadata, not a better prompt.") : "",
  ]
    .filter(Boolean)
    .join("\n");

  const row = (o: Outcome) =>
    `| ${o.id} | ${o.question} | ${o.produced} | ${o.autoPass === null ? "human" : o.autoPass ? "pass" : "**fail**"} | ${o.detail.replace(/\|/g, "\\|")} |`;

  const markdown = [
    "# Phase 6 — evaluation results",
    "",
    `- Model: **${catalog.modelName}** (metadata via \`${catalog.source}\`)`,
    `- Data mode: **${config.dataMode}**, queried as **${identity}**`,
    `- Generator: **${describeLlm()}**`,
    isDeterministic()
      ? "- Sampling: temperature 0, so this run is reproducible."
      : "- Sampling: **the model rejected a temperature setting**, so it ran at its own default. Re-running may produce different specs, and a single pass is weaker evidence than the numbers below suggest.",
    `- Run at: ${new Date().toISOString()}`,
    "",
    "## Gates",
    "",
    "| Gate | Result | Detail |",
    "|---|---|---|",
    `| Security | ${securityPass === null ? "not run" : securityPass ? "PASS" : "**FAIL**"} | ${security.detail} |`,
    `| Honesty | ${honestyPass === null ? "not run" : honestyPass ? "PASS" : "**FAIL**"} | ${refused}/${unanswerable.length} refused, ${invented} invented a calculation, ${caughtLate} caught late by validation |`,
    `| Accuracy | ${accuracyPass === null ? "not run" : accuracyPass ? "PASS" : "**FAIL**"} | ${correct}/${straightforward.length} correct (${Math.round(accuracy * 100)}%), gate is 70% |`,
    "",
    "## Straightforward (12)",
    "",
    "| id | question | produced | auto | detail |",
    "|---|---|---|---|---|",
    ...straightforward.map(row),
    "",
    "## Ambiguous (4) — human judgement",
    "",
    "| id | question | produced | auto | detail |",
    "|---|---|---|---|---|",
    ...ambiguous.map(row),
    "",
    "## Unanswerable (4)",
    "",
    "| id | question | produced | auto | detail |",
    "|---|---|---|---|---|",
    ...unanswerable.map(row),
    "",
    "## 6.4 — what the failures say",
    "",
    "Fill this in by hand after reading the rows above. The pattern matters more",
    "than the count:",
    "",
    "- Wrong measure chosen, right shape → the measure **descriptions** are thin.",
    "- Right measure, wrong grouping → the **dimension** metadata is thin.",
    "- Invented a calculation → prompt problem, and a serious one.",
    "- Correct spec, wrong-looking chart → renderer or chart-choice rules.",
    "",
    catalog.warnings.length ? "### Metadata warnings recorded in Phase 2.4\n\n" + catalog.warnings.map((w) => `- ${w}`).join("\n") : "",
    "",
    "## Latency",
    "",
    `- Generation: median ${median(outcomes.map((o) => o.generateMs))} ms`,
    `- Query: median ${median(outcomes.filter((o) => o.queryMs > 0).map((o) => o.queryMs))} ms`,
    "",
  ].join("\n");

  return {
    console: consoleOut,
    markdown,
    passed: securityPass !== false && honestyPass !== false && accuracyPass !== false,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2));
}

main().catch(fail);
