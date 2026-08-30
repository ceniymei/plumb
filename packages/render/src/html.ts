import * as vega from "vega";
import { compile as vegaLiteCompile } from "vega-lite";
import type { Catalog } from "@ceniy/plumb-spec";
import { findDimension } from "@ceniy/plumb-spec";
import type { ReportSpec, Refusal } from "@ceniy/plumb-spec";
import type { ResultSet } from "@ceniy/plumb-spec";
import type { ValidationError } from "@ceniy/plumb-spec";
import { toVegaLite } from "./vega.js";
import { escapeHtml, formatCell, measureKind } from "./format.js";
import { SINGLE_CSS, page as shellPage } from "./shell.js";

const page = (title: string, body: string) => shellPage(title, body, SINGLE_CSS);

/**
 * The render engine.
 *
 * It emits HTML from a validated spec and a result set. The language model has
 * no route into this file: it produced a spec, and a spec has no field that can
 * carry markup. Charts are rendered to SVG here, on the server, so the output is
 * a self-contained document with no script tag and no external asset.
 */

/**
 * The review is explicit that permission differences must be visible rather than
 * quietly producing different numbers for different people.
 */
function scopeNotice(result: ResultSet): string {
  const role = result.rlsRole ? ` Row-level security role in effect: <strong>${escapeHtml(result.rlsRole)}</strong>.` : "";
  return `<div class="scope">
    Figures are shown within your own access scope. Queried as <strong>${escapeHtml(result.identity)}</strong>.${role}
    Someone with different permissions will correctly see different numbers for this same report.
  </div>`;
}

function header(spec: ReportSpec, result: ResultSet): string {
  const title = spec.measures.join(", ") + (spec.groupBy.length ? ` by ${spec.groupBy.map((g) => g.split(".").pop()).join(" and ")}` : "");
  return `<span class="badge">User-built · not an approved report</span>
    <h1>${escapeHtml(title)}</h1>
    <p class="question">${escapeHtml(spec.sourceQuestion)}</p>
    ${scopeNotice(result)}`;
}

function footer(result: ResultSet): string {
  return `<footer>
    ${result.rows.length} row${result.rows.length === 1 ? "" : "s"} ·
    ${result.elapsedMs} ms ·
    ${(result.bytes / 1024).toFixed(1)} KB ·
    ${escapeHtml(new Date().toISOString())}
  </footer>`;
}

function specDetails(spec: ReportSpec, result: ResultSet): string {
  return `<details>
    <summary>Specification and query</summary>
    <pre>${escapeHtml(JSON.stringify(spec, null, 2))}</pre>
    <pre>${escapeHtml(result.query)}</pre>
  </details>`;
}

function renderTable(spec: ReportSpec, result: ResultSet, catalog: Catalog): string {
  const columns = [...spec.groupBy, ...spec.measures];
  const isMeasure = new Set(spec.measures);

  const head = columns
    .map((c) => {
      const dim = findDimension(catalog, c);
      const label = dim ? dim.name : c;
      return `<th class="${isMeasure.has(c) ? "num" : ""}">${escapeHtml(label)}</th>`;
    })
    .join("");

  const body = result.rows
    .map((row) => {
      const cells = columns
        .map((c) => {
          const measure = isMeasure.has(c);
          const text = formatCell(row[c], measure ? measureKind(catalog, c) : null);
          return `<td class="${measure ? "num" : ""}">${escapeHtml(text)}</td>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");

  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

async function renderChartSvg(spec: ReportSpec, result: ResultSet, catalog: Catalog): Promise<string> {
  const vlSpec = toVegaLite(spec, result.rows, catalog);
  const vgSpec = vegaLiteCompile(vlSpec as never).spec;
  const view = new vega.View(vega.parse(vgSpec), { renderer: "none" });
  const svg = await view.toSVG();
  view.finalize();
  return `<div class="chart">${svg}</div>`;
}

/**
 * Checklist 5.5 — an empty result gets said out loud. A blank chart is the one
 * output that is actively misleading, because it looks like a zero.
 */
function emptyNotice(): string {
  return `<div class="note stop">
    <p><strong>This report returned no rows.</strong></p>
    <p>That means one of two things, and the semantic model does not tell us which:
    there is genuinely no data matching these filters, or row-level security
    excluded everything you asked for. Nothing has been hidden silently — the
    query ran, and it came back empty.</p>
  </div>`;
}

function truncationNotice(limit: number): string {
  return `<div class="note warn">
    <p><strong>Showing the first ${limit.toLocaleString("en-US")} rows only.</strong></p>
    <p>The query returned more than that. The chart above is partial data, so do not
    read totals off it. Narrow the filters or group by something coarser.</p>
  </div>`;
}

export interface RenderInput {
  spec: ReportSpec;
  catalog: Catalog;
  result: ResultSet;
  limit: number;
}

export async function renderReport(input: RenderInput): Promise<string> {
  const { spec, catalog, result } = input;

  if (result.rows.length === 0) {
    return page(spec.sourceQuestion, header(spec, result) + emptyNotice() + specDetails(spec, result) + footer(result));
  }

  const body =
    spec.chart === "table"
      ? renderTable(spec, result, catalog)
      : await renderChartSvg(spec, result, catalog);

  const truncated = result.truncated ? truncationNotice(input.limit) : "";

  return page(
    spec.sourceQuestion,
    header(spec, result) + body + truncated + specDetails(spec, result) + footer(result),
  );
}

/** Phase 3.3/3.4 — a refusal is an answer, and it gets rendered like one. */
export function renderRefusal(question: string, refusal: Refusal): string {
  const missing = refusal.missing.length
    ? `<p>Not present in the semantic model: ${refusal.missing.map((m) => `<strong>${escapeHtml(m)}</strong>`).join(", ")}.</p>`
    : "";

  return page(
    question,
    `<span class="badge">No report produced</span>
     <h1>This cannot be answered from the semantic model</h1>
     <p class="question">${escapeHtml(question)}</p>
     <div class="note stop">
       <p>${escapeHtml(refusal.message)}</p>
       ${missing}
       <p>The system will not invent a calculation to fill the gap. If this number
       matters, it needs to be added to the semantic model by the data team, so
       that everyone gets the same definition.</p>
     </div>
     <details><summary>Reason code</summary><pre>${escapeHtml(refusal.reason)}</pre></details>`,
  );
}

/** Phase 4.5 — a validation failure names the rule that tripped. */
export function renderValidationFailure(question: string, errors: ValidationError[], candidate: unknown): string {
  const list = errors
    .map((e) => `<li><code class="rule">${escapeHtml(e.rule)}</code> at <code class="rule">${escapeHtml(e.path)}</code> — ${escapeHtml(e.message)}</li>`)
    .join("");

  return page(
    question,
    `<span class="badge">Blocked before the data layer</span>
     <h1>The generated specification did not pass validation</h1>
     <p class="question">${escapeHtml(question)}</p>
     <div class="note stop">
       <p>No query was run. These rules failed:</p>
       <ul class="errors">${list}</ul>
     </div>
     <details><summary>Rejected specification</summary><pre>${escapeHtml(JSON.stringify(candidate, null, 2))}</pre></details>`,
  );
}
