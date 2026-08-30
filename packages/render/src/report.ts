import * as vega from "vega";
import { compile as vegaLiteCompile } from "vega-lite";
import type { Catalog } from "@ceniy/plumb-spec";
import { findDimension } from "@ceniy/plumb-spec";
import type { Block, ReportDoc } from "@ceniy/plumb-spec";
import type { BlockResult, ReportResult } from "@ceniy/plumb-spec";
import { effectiveFilters, parameterValues } from "@ceniy/plumb-spec";
import { toVegaLite } from "./vega.js";
import { escapeHtml, formatCell, measureKind } from "./format.js";
import { REPORT_CSS, page } from "./shell.js";

/**
 * The render engine for a multi-block report.
 *
 * The model produced a spec. Everything visible here — layout, tiles, charts,
 * captions, the scope banner — is built by this file from that spec, which is
 * why the model has no route to emitting markup. Titles are the only prose it
 * contributes, and they are escaped and validated against the measures the block
 * actually reads.
 */

const WIDTHS: Record<Block["width"], number> = { full: 6, half: 3, third: 2 };

/** Charts are sized to their column so a third-width donut is not a full-width one squashed. */
const CHART_SIZE: Record<Block["width"], { width: number; height: number }> = {
  full: { width: 780, height: 320 },
  half: { width: 380, height: 260 },
  third: { width: 240, height: 220 },
};

function scopeChips(report: ReportDoc, catalog: Catalog): string {
  if (report.filters.length === 0) return "";

  const chips = report.filters
    .map((f) => {
      const dim = findDimension(catalog, f.field);
      const values = Array.isArray(f.value) ? f.value.join(", ") : String(f.value);
      const op = f.op === "gte" ? "≥" : f.op === "lte" ? "≤" : "";
      return `<span class="chip">${escapeHtml(dim?.name ?? f.field)} ${escapeHtml(op)} <strong>${escapeHtml(values)}</strong></span>`;
    })
    .join("");

  return `<div class="chips"><span class="chips-label">Applies to every view on this page</span>${chips}</div>`;
}

/** What this block actually read. Printed under every title so prose cannot hide the source. */
function provenance(report: ReportDoc, block: Block, catalog: Catalog): string {
  const parts: string[] = [block.measures.join(" · ")];

  const groupBy = block.type === "kpi" ? [] : block.groupBy;
  if (groupBy.length > 0) {
    parts.push(`by ${groupBy.map((g) => findDimension(catalog, g)?.name ?? g).join(", ")}`);
  }

  const own = block.filters.length;
  if (own > 0) parts.push(`${own} extra filter${own === 1 ? "" : "s"}`);

  return `<p class="provenance">${escapeHtml(parts.join("  ·  "))}</p>`;
}

function renderKpi(entry: BlockResult, catalog: Catalog): string {
  const row = entry.result.rows[0];

  const tiles = entry.block.measures
    .map((id) => {
      const value = row ? formatCell(row[id], measureKind(catalog, id)) : "—";
      return `<div class="tile"><div class="tile-value">${escapeHtml(value)}</div><div class="tile-label">${escapeHtml(id)}</div></div>`;
    })
    .join("");

  return `<div class="tiles">${tiles}</div>`;
}

function renderTable(entry: BlockResult, catalog: Catalog): string {
  const block = entry.block;
  const groupBy = block.type === "kpi" ? [] : block.groupBy;
  const columns = [...groupBy, ...block.measures];
  const isMeasure = new Set(block.measures);

  const head = columns
    .map((c) => {
      const label = findDimension(catalog, c)?.name ?? c;
      return `<th class="${isMeasure.has(c) ? "num" : ""}">${escapeHtml(label)}</th>`;
    })
    .join("");

  const body = entry.result.rows
    .map(
      (row) =>
        `<tr>${columns
          .map((c) => {
            const measure = isMeasure.has(c);
            const text = formatCell(row[c], measure ? measureKind(catalog, c) : null);
            return `<td class="${measure ? "num" : ""}">${escapeHtml(text)}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("");

  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

async function renderChart(entry: BlockResult, catalog: Catalog): Promise<string> {
  if (entry.block.type !== "chart") return "";

  const size = CHART_SIZE[entry.block.width];
  const vlSpec = toVegaLite(
    { chart: entry.block.chart, measures: entry.block.measures, groupBy: entry.block.groupBy },
    entry.result.rows,
    catalog,
    size,
  );

  const view = new vega.View(vega.parse(vegaLiteCompile(vlSpec as never).spec), { renderer: "none" });
  const svg = await view.toSVG();
  view.finalize();
  return `<div class="chart">${svg}</div>`;
}

/**
 * What went wrong with one view.
 *
 * `alone` is the difference between a gap and an outage. "The rest of the page
 * is unaffected and still correct" is a reassurance worth giving when one query
 * out of six failed, and a plain untruth when all six did — printed six times,
 * it tells the reader the page is fine while they look at nothing but errors.
 */
function blockNote(entry: BlockResult, alone: boolean): string {
  const rest = alone
    ? "The rest of the page is unaffected and still correct."
    : "Every view on this page failed the same way, so this is not a problem with this view.";

  if (entry.error && /\b429\b|rate.?limit/i.test(entry.error)) {
    return `<div class="note warn"><p><strong>The model is busy.</strong> This view was throttled after retrying. Reload in a moment — ${rest}</p></div>`;
  }
  if (entry.error) {
    return `<div class="note stop"><p><strong>This view could not be loaded.</strong></p><p>${escapeHtml(entry.error)}</p><p>${rest}</p></div>`;
  }
  if (entry.result.rows.length === 0) {
    return `<div class="note stop"><p><strong>No rows.</strong> Either nothing matches these filters, or row-level security excluded it. The query ran and came back empty.</p></div>`;
  }
  if (entry.result.truncated) {
    return `<div class="note warn"><p><strong>Partial data.</strong> Showing the first ${entry.plan.limit.toLocaleString("en-US")} rows only — do not read totals off this view.</p></div>`;
  }
  return "";
}

async function renderBody(entry: BlockResult, catalog: Catalog, alone: boolean): Promise<string> {
  const note = blockNote(entry, alone);
  const hasRows = entry.result.rows.length > 0 && !entry.error;

  let body = "";
  if (hasRows) {
    if (entry.block.type === "kpi") body = renderKpi(entry, catalog);
    else if (entry.block.type === "table") body = renderTable(entry, catalog);
    else body = await renderChart(entry, catalog);
  }

  return note + body;
}

/**
 * One block, with one body per parameter value.
 *
 * Every variant is rendered up front and all but one hidden. That trades page
 * size for the reader never waiting: switching is instant and works with no
 * network at all, which matters for a file that gets saved and mailed around.
 * A high-cardinality parameter would make this the wrong trade, which is why
 * validation caps it.
 */
async function renderBlock(
  index: number,
  report: ReportDoc,
  catalog: Catalog,
  variants: Array<{ value: string; entry: BlockResult }>,
  served = false,
  alone = true,
): Promise<string> {
  const block = variants[0]!.entry.block;

  const bodies = await Promise.all(
    variants.map(async ({ value, entry }, i) => {
      const body = await renderBody(entry, catalog, alone);
      const hidden = i === 0 ? "" : " hidden";
      return report.parameter && !served
        ? `<div class="variant" data-variant="${escapeHtml(value)}"${hidden}>${body}</div>`
        : body;
    }),
  );

  return `<section class="block span-${WIDTHS[block.width]}" data-block="${index}">
    <h2>${escapeHtml(block.title)}</h2>
    ${provenance(report, block, catalog)}
    ${bodies.join("")}
  </section>`;
}

/**
 * The only script on the page, and it is ours: fixed, hand-written, and it does
 * exactly one thing. The invariant that matters was never "no JavaScript" — it
 * is that nothing the language model produces becomes markup or code. A spec has
 * no field that could carry either.
 */
function parameterScript(): string {
  return `<script>
(function () {
  var select = document.getElementById("report-parameter");
  if (!select) return;
  function apply(value) {
    document.querySelectorAll("[data-variant]").forEach(function (el) {
      el.hidden = el.getAttribute("data-variant") !== value;
    });
    document.querySelectorAll("[data-chip-value]").forEach(function (el) {
      el.textContent = value;
    });
  }
  select.addEventListener("change", function () { apply(select.value); });
})();
</script>`;
}

function parameterControl(report: ReportDoc, catalog: Catalog, opts: RenderOptions): string {
  if (!report.parameter) return "";

  const values = parameterValues(report, catalog);
  const dim = findDimension(catalog, report.parameter.field);
  const field = `<span class="control-field">${escapeHtml(dim?.id ?? report.parameter.field)}</span>`;
  const note = `<span class="control-note">${values.length} value${values.length === 1 ? "" : "s"} · every view on this page follows this choice</span>`;
  const label = `<span class="control-label">${escapeHtml(report.parameter.label)}</span>`;

  // Served: each value is a link, so the server queries only what was asked for
  // and the page needs no script at all.
  if (opts.link) {
    const links = values
      .map((v) => {
        const current = v === opts.selected;
        return `<a class="choice${current ? " current" : ""}" href="${escapeHtml(opts.link!(v))}"${current ? ' aria-current="true"' : ""}>${escapeHtml(v)}</a>`;
      })
      .join("");
    return `<div class="control">${label}<span class="choices">${links}</span>${note}${field}</div>`;
  }

  // Standalone file: every value is already on the page, and a small script
  // swaps between them.
  const options = values
    .map((v, i) => `<option value="${escapeHtml(v)}"${i === 0 ? " selected" : ""}>${escapeHtml(v)}</option>`)
    .join("");
  return `<div class="control">
    <label class="control-label" for="report-parameter">${escapeHtml(report.parameter.label)}</label>
    <select id="report-parameter">${options}</select>
    ${note}${field}
  </div>`;
}

export interface RenderOptions {
  /**
   * When present, the report is being served rather than written to a file: the
   * parameter becomes a set of links and only the selected variant is drawn.
   */
  link?: (value: string) => string;
  selected?: string;
  /**
   * When the *model* last took in data. Printed instead of, not alongside, the
   * render time — a live query still returns whatever the model last loaded, and
   * showing the render time invites the reader to believe otherwise.
   */
  dataAsOf?: { lastRefreshed: string | null; known: boolean };
}

export async function renderReportPage(args: {
  report: ReportDoc;
  catalog: Catalog;
  results: ReportResult;
  options?: RenderOptions;
}): Promise<string> {
  const { report, catalog, results } = args;
  const opts = args.options ?? {};

  // Group by block index across variants, so each block carries all of its
  // versions rather than the page carrying several copies of itself.
  // Served pages carry one variant; standalone files carry all of them.
  const variantSets =
    opts.link || results.variants.length === 0 ? [{ value: opts.selected ?? "", blocks: results.blocks }] : results.variants;

  const failed = results.blocks.filter((b) => b.error).length;
  const everythingFailed = failed > 0 && failed === results.blocks.length;

  const blocks = await Promise.all(
    report.blocks.map((_, index) =>
      renderBlock(
        index,
        report,
        catalog,
        variantSets.map((v) => ({ value: v.value, entry: v.blocks[index]! })),
        Boolean(opts.link),
        !everythingFailed,
      ),
    ),
  );
  const shared = results.blocks.filter((b) => b.shared).length;

  const header = `
    <header class="report-head">
      <span class="badge">User-built · not an approved report</span>
      <h1>${escapeHtml(report.title)}</h1>
      ${report.subtitle ? `<p class="subtitle">${escapeHtml(report.subtitle)}</p>` : ""}
      <p class="question">Generated from: “${escapeHtml(report.sourceQuestion)}”</p>
      ${parameterControl(report, catalog, opts)}
      ${scopeChips(report, catalog)}
      <div class="scope">
        Figures are shown within your own access scope. Queried as <strong>${escapeHtml(results.identity)}</strong>.
        Someone with different permissions will correctly see different numbers for this same report.
      </div>
      ${
        everythingFailed
          ? `<div class="note stop"><p><strong>Nothing on this page loaded.</strong> All
             ${results.blocks.length} quer${results.blocks.length === 1 ? "y" : "ies"} failed, so there
             are no figures here — not low figures, no figures. The reason is repeated under each
             view below.</p></div>`
          : ""
      }
    </header>`;

  const footer = `
    <footer>
      ${report.blocks.length} view${report.blocks.length === 1 ? "" : "s"}${results.variants.length > 1 ? ` × ${results.variants.length} selections` : ""} ·
      ${results.queriesIssued} quer${results.queriesIssued === 1 ? "y" : "ies"}${shared > 0 ? ` (${shared} reused)` : ""} ·
      ${results.elapsedMs} ms total${failed > 0 ? ` · <strong>${failed} failed</strong>` : ""}
      <br>${freshness(opts)}
      <details>
        <summary>Specification</summary>
        <pre>${escapeHtml(JSON.stringify(report, null, 2))}</pre>
      </details>
      <details>
        <summary>Queries</summary>
        <pre>${escapeHtml(results.blocks.filter((b) => !b.shared).map((b) => b.result.query).join("\n\n"))}</pre>
      </details>
    </footer>`;

  // A served page swaps variants by navigating, so it needs no script.
  const script = report.parameter && !opts.link ? parameterScript() : "";
  return page(report.title, `${header}<div class="grid">${blocks.join("")}</div>${footer}${script}`, REPORT_CSS);
}

/**
 * What the reader needs to judge how current the numbers are.
 *
 * The render time is not that. A page can be drawn this second and still show
 * what the model loaded last night, so the model's own refresh is the honest
 * figure — and when it cannot be determined, saying so beats substituting a
 * timestamp that means something else.
 */
function freshness(opts: RenderOptions): string {
  const drawn = `drawn ${escapeHtml(new Date().toISOString())}`;
  if (!opts.dataAsOf) return drawn;
  if (opts.dataAsOf.known && opts.dataAsOf.lastRefreshed) {
    return `data as of ${escapeHtml(opts.dataAsOf.lastRefreshed)} (the model's last refresh) · ${drawn}`;
  }
  return `the model does not report when it last took in data, so how current these figures are is unknown · ${drawn}`;
}

/** Applied filters are worth showing even when a report fails, so the reader knows what was asked. */
export function describeScope(report: ReportDoc, catalog: Catalog): string {
  return effectiveFilters(report, report.blocks[0]!)
    .map((f) => `${findDimension(catalog, f.field)?.name ?? f.field}=${Array.isArray(f.value) ? f.value.join("|") : f.value}`)
    .join(", ");
}
