import { escapeHtml } from "./format.js";

/**
 * The page shell, shared by the single-chart and report renderers.
 *
 * Self-contained by design: no external stylesheet, no remote font, no network
 * of any kind. Charts arrive as inline SVG, already rendered.
 *
 * A parameterised report also carries one small script, written by hand in
 * `render/report.ts`, which shows and hides pre-rendered variants. The invariant
 * was never "no JavaScript" — it is that nothing the language model produces
 * becomes markup or code, and a spec has no field that could carry either.
 */

export const BASE_CSS = `
  :root {
    --ink: #1c1c1c; --muted: #6b6b6b; --faint: #8c8c8c; --line: #e4e4e4;
    --bg: #ffffff; --panel: #fafafa; --accent: #2f5d8a;
    --warn-bg: #fdf6e3; --warn-line: #d9c27a; --warn-ink: #6b5316;
    --stop-bg: #fdf0ee; --stop-line: #dfa79b; --stop-ink: #7d2c19;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 32px 24px; background: var(--bg); color: var(--ink);
    font: 15px/1.55 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  /*
   * Links.
   *
   * Without this they fall back to the browser's blue-then-purple, which is the
   * one colour on the page nobody chose — a saved-report list rendered as
   * default hyperlinks looks like an unstyled directory index sitting inside an
   * otherwise considered page. Prose links keep their underline: colour alone
   * is not a link, and most of these sit mid-sentence on a page explaining what
   * just went wrong.
   */
  a { color: var(--accent); text-underline-offset: 2px; text-decoration-thickness: 1px; }
  a:hover { color: #24486b; }
  /* In a table of report names the column heading already says what they are,
     so the underline is noise until you reach for one. */
  td a { text-decoration: none; }
  td a:hover { text-decoration: underline; }
  .badge {
    display: inline-block; font-size: 11px; letter-spacing: .07em; text-transform: uppercase;
    color: var(--muted); border: 1px solid var(--line); border-radius: 3px; padding: 3px 8px;
  }
  h1 { font-size: 21px; font-weight: 600; margin: 14px 0 4px; letter-spacing: -0.01em; }
  .question { color: var(--muted); font-size: 14px; margin: 0 0 20px; }
  .scope {
    background: var(--panel); border: 1px solid var(--line); border-radius: 5px;
    padding: 11px 14px; font-size: 13px; color: var(--muted);
  }
  .scope strong { color: var(--ink); font-weight: 600; }
  .chart { margin: 8px 0 4px; overflow-x: auto; }
  .chart svg { max-width: 100%; height: auto; }
  table { border-collapse: collapse; width: 100%; font-size: 13.5px; }
  th, td { text-align: left; padding: 7px 12px; border-bottom: 1px solid var(--line); }
  th { font-weight: 600; font-size: 11.5px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 5px; }
  .note { border-radius: 5px; padding: 11px 13px; font-size: 13px; margin: 10px 0; }
  .note.warn { background: var(--warn-bg); border: 1px solid var(--warn-line); color: var(--warn-ink); }
  .note.stop { background: var(--stop-bg); border: 1px solid var(--stop-line); color: var(--stop-ink); }
  .note p { margin: 0 0 5px; } .note p:last-child { margin-bottom: 0; }
  details { margin-top: 12px; }
  summary { cursor: pointer; font-size: 13px; color: var(--muted); }
  pre {
    background: var(--panel); border: 1px solid var(--line); border-radius: 5px;
    padding: 12px; overflow-x: auto; font-size: 12.5px; line-height: 1.5;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 10px 0 0;
  }
  footer { margin-top: 26px; padding-top: 14px; border-top: 1px solid var(--line); font-size: 12px; color: var(--faint); }
  ul.errors { margin: 6px 0 0; padding-left: 20px; } ul.errors li { margin: 3px 0; }
  code.rule { font-family: ui-monospace, Menlo, monospace; font-size: 12px; }
`;

/** Single-chart pages stay narrow; a report needs the width. */
export const SINGLE_CSS = `${BASE_CSS}
  main { max-width: 860px; margin: 0 auto; }
`;

export const REPORT_CSS = `${BASE_CSS}
  main { max-width: 1120px; margin: 0 auto; }
  .report-head { margin-bottom: 22px; }
  .subtitle { font-size: 15px; color: var(--muted); margin: 2px 0 10px; max-width: 70ch; }
  .report-head .question { font-size: 13px; color: var(--faint); font-style: italic; margin-bottom: 12px; }

  .control {
    display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px;
    padding: 11px 14px; margin-bottom: 12px;
    background: #eef3f8; border: 1px solid #cfdded; border-radius: 6px;
  }
  .control-label { font-size: 13px; font-weight: 600; color: #2f5d8a; }
  .choices { display: flex; flex-wrap: wrap; gap: 6px; }
  .choice {
    font-size: 13px; padding: 3px 11px; border-radius: 13px; text-decoration: none;
    background: #fff; border: 1px solid #a9c2da; color: #2f5d8a;
  }
  .choice:hover { background: #dbe7f2; }
  .choice.current { background: #2f5d8a; border-color: #2f5d8a; color: #fff; font-weight: 600; }
  .control select {
    font: inherit; font-size: 14px; padding: 4px 8px;
    border: 1px solid #a9c2da; border-radius: 4px; background: #fff; color: var(--ink);
    min-width: 170px;
  }
  .control-note { font-size: 12px; color: #5b7fa3; }
  .control-field {
    margin-left: auto; font-size: 11px; color: #7d99b5;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-bottom: 12px; }
  .chips-label { font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--faint); margin-right: 4px; }
  .chip {
    font-size: 12.5px; padding: 3px 9px; border-radius: 12px;
    background: #eef3f8; border: 1px solid #cfdded; color: #2f5d8a;
  }
  .chip strong { font-weight: 600; }

  .grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 18px; align-items: start; }
  .block {
    border: 1px solid var(--line); border-radius: 7px; padding: 15px 17px 17px;
    background: var(--bg); min-width: 0;
  }
  .span-6 { grid-column: span 6; } .span-3 { grid-column: span 3; } .span-2 { grid-column: span 2; }

  .block h2 { font-size: 15px; font-weight: 600; margin: 0; letter-spacing: -0.005em; }
  .provenance {
    font-size: 11.5px; color: var(--faint); margin: 3px 0 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }

  .tiles { display: flex; flex-wrap: wrap; gap: 26px; }
  .tile { min-width: 130px; }
  .tile-value { font-size: 26px; font-weight: 600; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .tile-label { font-size: 12px; color: var(--muted); margin-top: 2px; }

  @media (max-width: 900px) {
    .grid { grid-template-columns: repeat(2, 1fr); }
    .span-6, .span-3, .span-2 { grid-column: span 2; }
  }
`;

export function page(title: string, body: string, css: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${css}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}
