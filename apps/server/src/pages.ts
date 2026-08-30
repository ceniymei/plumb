import { REPORT_CSS, escapeHtml, page as shell } from "@ceniy/plumb-render";
import { listReports } from "./store.js";

/**
 * The bar that appears on every page.
 *
 * Saved reports were reachable only by typing the URL or by stumbling onto an
 * error page that happened to link there. A place you can only find if you
 * already know it exists is not somewhere anyone will find.
 */
export function nav(here: "ask" | "saved" | "report"): string {
  const count = listReports().length;
  const link = (href: string, text: string, current: boolean) =>
    current
      ? `<span class="nav-here">${escapeHtml(text)}</span>`
      : `<a href="${href}">${escapeHtml(text)}</a>`;

  return `<nav class="nav">
    ${link("/", "Ask for a report", here === "ask")}
    ${link("/saved", `Saved reports${count ? ` (${count})` : ""}`, here === "saved")}
  </nav>`;
}

export const NAV_CSS = `
  .reopen {
    max-width: 1120px; margin: 0 auto 16px; display: flex; align-items: center; gap: 10px;
  }
  .reopen button {
    font: inherit; font-size: 13.5px; font-weight: 600; padding: 6px 14px; cursor: pointer;
    border: 1px solid #2f5d8a; border-radius: 6px; background: #fff; color: #2f5d8a;
  }
  .reopen button:hover { background: #eef3f8; }
  .reopen span { font-size: 12.5px; color: var(--faint); }

  .nav {
    max-width: 1120px; margin: 0 auto 18px; padding-bottom: 10px;
    border-bottom: 1px solid var(--line); display: flex; gap: 18px; font-size: 13.5px;
  }
  .nav a { color: #2f5d8a; text-decoration: none; }
  .nav a:hover { text-decoration: underline; }
  .nav-here { color: var(--ink); font-weight: 600; }
`;

/** Server pages that are not reports — the saved list, and the ways a report can fail. */
export function page(title: string, body: string, here: "ask" | "saved" | "report" = "saved"): string {
  return shell(
    title,
    `${nav(here)}<div style="max-width:860px;margin:0 auto">${body}</div>`,
    REPORT_CSS + NAV_CSS,
  );
}
