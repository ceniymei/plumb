import { REPORT_CSS, page as shell } from "@ceniy/plumb-render";

/** Server pages that are not reports — the index, and the ways a report can fail. */
export function page(title: string, body: string): string {
  return shell(title, `<div style="max-width:860px;margin:0 auto">${body}</div>`, REPORT_CSS);
}
