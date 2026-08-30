import type { Catalog, DataAdapter } from "@ceniy/plumb-spec";
import { describeRebind, executeReport, rebind, validateReport, formatErrors } from "@ceniy/plumb-spec";
import { renderReportPage } from "@ceniy/plumb-render";
import type { ModelFreshness } from "@ceniy/plumb-powerbi";
import { bindSpec } from "@ceniy/plumb-spec";
import { loadReport, listReports, reportExists, saveReport, slugify } from "./store.js";
import { nav, NAV_CSS, page } from "./pages.js";
import { chatPage, CHAT_STYLES } from "./chat-page.js";
import { getConversation, send, startConversation } from "./conversation.js";

/**
 * Turning a saved report into a response.
 *
 * The order is the same four steps as everywhere else, with one added at the
 * front: rebind the saved spec against the model as it is *now*, before
 * validating it. A report saved in March is not a report about the model in
 * September, and pretending otherwise is how a page keeps rendering after the
 * thing it describes has moved.
 *
 * Nothing is cached. Row-level security makes every result specific to the
 * viewer, so a shared cache would be a data leak, and a per-viewer one buys
 * little at this size. When that changes, the key has to include the identity.
 */

export interface Deps {
  catalog: Catalog;
  adapter: DataAdapter;
  freshness: () => Promise<ModelFreshness>;
}

export interface Reply {
  status: number;
  contentType: string;
  body: string;
  headers?: Record<string, string>;
}

const html = (status: number, body: string): Reply => ({ status, contentType: "text/html; charset=utf-8", body });
const json = (status: number, value: unknown): Reply => ({
  status,
  contentType: "application/json; charset=utf-8",
  body: JSON.stringify(value, null, 2),
});

export async function handle(url: URL, deps: Deps, body?: URLSearchParams): Promise<Reply> {
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/") return html(200, chatPage(startConversation(), null));
  if (path === "/saved") return html(200, indexPage());
  if (path === "/chat" && body) return chat(body, deps);
  if (path === "/reopen" && body) return reopen(body, deps);
  if (path === "/save" && body) return saveFromChat(body, deps);

  const chatMatch = /^\/chat\/([0-9a-f-]{36})$/.exec(path);
  if (chatMatch) {
    const conversation = getConversation(chatMatch[1]!);
    if (!conversation) return html(404, page("Conversation gone", "<h1>That conversation has ended</h1><p class=\"question\">Conversations live in memory, so a restart clears them. <a href=\"/\">Start another.</a></p>"));
    return renderConversation(conversation, url, deps);
  }

  const jsonMatch = /^\/report\/([^/]+)\.json$/.exec(path);
  if (jsonMatch) {
    const saved = loadReport(decodeURIComponent(jsonMatch[1]!));
    return saved ? json(200, saved) : json(404, { error: "No such report" });
  }

  const reportMatch = /^\/report\/([^/]+)$/.exec(path);
  if (reportMatch) return renderSaved(decodeURIComponent(reportMatch[1]!), url, deps);

  return html(404, page("Not found", `<h1>Not found</h1><p class="question">Nothing is served at ${escape(path)}.</p>`));
}

function escape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function indexPage(): string {
  const reports = listReports();
  if (reports.length === 0) {
    return page(
      "No saved reports",
      `<h1>No saved reports</h1>
       <p class="question">Nothing kept yet. <a href="/">Ask for a report</a>, then name it and save it.</p>`,
    );
  }

  const rows = reports
    .map(
      (r) =>
        `<tr><td><a href="/report/${encodeURIComponent(r.id)}">${escape(r.title)}</a></td>
         <td>${escape(r.savedAt)}</td>
         <td>${r.fullyBound ? "" : "<strong>name-matched only</strong>"}</td></tr>`,
    )
    .join("");

  return page(
    "Saved reports",
    `<h1>Saved reports</h1>
     <div class="table-wrap"><table>
       <thead><tr><th>Report</th><th>Saved</th><th>Binding</th></tr></thead>
       <tbody>${rows}</tbody>
     </table></div>
     <p class="question">Each one is re-queried when you open it.</p>`,
  );
}

/**
 * A message. Generation or refinement, validated, then the report as it now
 * stands — including when the turn changed nothing, because the reader needs to
 * see that too.
 */
async function chat(body: URLSearchParams, deps: Deps): Promise<Reply> {
  const conversation = getConversation(body.get("conversation") ?? "");

  // Bouncing to a fresh page here is what made this confusing to diagnose: the
  // message vanished, the page looked untouched, and nothing said why. Say why.
  if (!conversation) return html(410, lostConversation(body.get("message")));

  const message = (body.get("message") ?? "").trim();
  if (!message) return redirect(`/chat/${conversation.id}`);

  await send(conversation, message, deps.catalog);
  return redirect(`/chat/${conversation.id}`);
}

function lostConversation(message: string | null): string {
  return page(
    "That conversation has ended",
    `<h1>That conversation has ended</h1>
     <div class="note warn">
       <p>Conversations are held in memory, so restarting the server clears them.</p>
       ${message ? `<p>What you asked was: <strong>${escape(message)}</strong></p>` : ""}
     </div>
     <p class="question"><a href="/">Start another</a> — or open one you saved from <a href="/saved">saved reports</a>.</p>`,
  );
}

/**
 * Opens a saved report as a conversation, so it can be changed.
 *
 * Saving was a one-way door: the report could be viewed forever and never
 * edited again, and "change it" meant describing the whole thing from scratch.
 * The spec is rebound first, exactly as viewing does — a report saved in March
 * is not a report about the model in September, whichever way you open it.
 */
async function reopen(body: URLSearchParams, deps: Deps): Promise<Reply> {
  const id = (body.get("id") ?? "").trim();
  const saved = loadReport(id);
  if (!saved) return html(404, page("Not found", `<h1>Not found</h1><p class="question">No report saved as “${escape(id)}”.</p>`));

  if (saved.modelId !== deps.catalog.modelId) {
    return html(409, wrongModel(saved.spec.title, saved.modelId, deps.catalog.modelId));
  }

  const bound = rebind(saved, deps.catalog);
  if (bound.broken.length > 0) {
    return html(409, brokenReport(saved.spec.title, describeRebind(bound), saved.spec));
  }

  const validation = validateReport(bound.spec, deps.catalog);
  if (!validation.ok) {
    return html(409, page("Report no longer valid",
      `<h1>${escape(saved.spec.title)}</h1>
       <div class="note stop"><p><strong>This report no longer passes validation, so it cannot be edited either.</strong></p>
       <pre>${escape(formatErrors(validation.errors))}</pre></div>`));
  }

  const notes = describeRebind(bound);
  const conversation = startConversation({
    spec: validation.report,
    originId: id,
    note: notes.length ? `The model has changed since it was saved:\n${notes.join("\n")}` : null,
  });

  return redirect(`/chat/${conversation.id}`);
}

async function saveFromChat(body: URLSearchParams, deps: Deps): Promise<Reply> {
  const conversation = getConversation(body.get("conversation") ?? "");
  if (!conversation?.spec) return html(410, lostConversation(null));

  const typed = (body.get("id") ?? "").trim();
  if (!typed) return redirect(`/chat/${conversation.id}`);

  // Whatever they typed is a name. Turning it into something a filesystem will
  // accept is this program's job, not theirs.
  const id = slugify(typed);
  if (!id) {
    return html(
      400,
      page(
        "That name cannot be used",
        `<h1>That name cannot be used</h1>
         <div class="note stop"><p>“${escape(typed)}” leaves nothing usable once it is
         reduced to letters, digits and hyphens. Try a name with some Latin letters or digits in it.</p></div>
         <p class="question"><a href="/chat/${conversation.id}">Back to the report</a></p>`,
      ),
    );
  }

  // Overwriting someone's saved report because a name collided is data loss, so
  // it takes a second, deliberate click — unless this conversation was opened
  // from that very report, in which case replacing it is the whole point.
  const updatingItsOwn = conversation.originId === id;
  if (reportExists(id) && !updatingItsOwn && body.get("overwrite") !== "1") {
    return html(
      409,
      page(
        "That name is taken",
        `<h1>“${escape(id)}” already exists</h1>
         <p class="question">Saving would replace it. There is no undo.</p>
         <form method="post" action="/save">
           <input type="hidden" name="conversation" value="${escape(conversation.id)}">
           <input type="hidden" name="id" value="${escape(id)}">
           <input type="hidden" name="overwrite" value="1">
           <button type="submit">Replace it</button>
         </form>
         <p class="question">
           <a href="/report/${encodeURIComponent(id)}">See what is there now</a> ·
           <a href="/chat/${conversation.id}">Back, and pick another name</a>
         </p>`,
      ),
    );
  }

  saveReport(id, bindSpec(conversation.spec, deps.catalog, new Date().toISOString()));
  return redirect(`/report/${encodeURIComponent(id)}`);
}

/** Redirect after a post, so a reload does not re-send the message. */
function redirect(to: string): Reply {
  return { status: 303, contentType: "text/html; charset=utf-8", body: "", headers: { Location: to } };
}

async function renderConversation(
  conversation: NonNullable<ReturnType<typeof getConversation>>,
  url: URL,
  deps: Deps,
): Promise<Reply> {
  if (!conversation.spec) return html(200, chatPage(conversation, null));

  const results = await executeReport({
    report: conversation.spec,
    catalog: deps.catalog,
    adapter: deps.adapter,
    parameterValue: url.searchParams.get("value") ?? undefined,
  });

  const reportHtml = await renderReportPage({
    report: conversation.spec,
    catalog: deps.catalog,
    results,
    options: {
      link: (value) => `/chat/${conversation.id}?value=${encodeURIComponent(value)}`,
      selected: results.variants[0]?.value,
      dataAsOf: await deps.freshness(),
    },
  });

  return html(200, chatPage(conversation, reportHtml.replace("</style>", `${CHAT_STYLES}</style>`)));
}

async function renderSaved(id: string, url: URL, deps: Deps): Promise<Reply> {
  const saved = loadReport(id);
  if (!saved) {
    return html(404, page("Not found", `<h1>Not found</h1><p class="question">No report saved as “${escape(id)}”.</p>`));
  }

  // 0. The stable ids belong to one model. Opened against another, every
  //    reference would report itself lost, which names the symptom not the cause.
  if (saved.modelId !== deps.catalog.modelId) {
    return html(409, wrongModel(saved.spec.title, saved.modelId, deps.catalog.modelId));
  }

  // 1. Rebind against the model as it is now.
  const bound = rebind(saved, deps.catalog);
  if (bound.broken.length > 0) {
    return html(409, brokenReport(saved.spec.title, describeRebind(bound), saved.spec));
  }

  // 2. Validate. A model can change in ways that break a spec without deleting
  //    anything — a column losing its order, say.
  const validation = validateReport(bound.spec, deps.catalog);
  if (!validation.ok) {
    return html(
      409,
      page(
        "Report no longer valid",
        `<h1>${escape(saved.spec.title)}</h1>
         <div class="note stop">
           <p><strong>This report no longer passes validation against the model.</strong></p>
           <pre>${escape(formatErrors(validation.errors))}</pre>
         </div>`,
      ),
    );
  }

  // 3 and 4. Query and render, now.
  const parameterValue = url.searchParams.get("value") ?? undefined;
  const results = await executeReport({
    report: validation.report,
    catalog: deps.catalog,
    adapter: deps.adapter,
    parameterValue,
  });

  const body = await renderReportPage({
    report: validation.report,
    catalog: deps.catalog,
    results,
    options: {
      link: (value) => `/report/${encodeURIComponent(id)}?value=${encodeURIComponent(value)}`,
      selected: results.variants[0]?.value ?? parameterValue,
      dataAsOf: await deps.freshness(),
    },
  });

  // A rename the model made is followed, and said out loud rather than hidden.
  const notes = [...bound.renames, ...bound.weak].length > 0 ? noticeFor(describeRebind(bound)) : "";
  const header = `${nav("report")}
    <form class="reopen" method="post" action="/reopen">
      <input type="hidden" name="id" value="${escape(id)}">
      <button type="submit">Continue editing</button>
      <span>opens this report in a conversation, where you can change it</span>
    </form>${notes}`;
  return html(200, body.replace("<main>", `<main>${header}`).replace("</style>", `${NAV_CSS}</style>`));
}

/**
 * A report saved against one model, opened against another.
 *
 * The stable ids belong to the model that issued them, so rebinding against a
 * different one reports every reference as lost — a wall of "identity gone"
 * that describes the symptom and hides the cause. The saved modelId says the
 * cause outright, so check it first.
 */
function wrongModel(title: string, savedFor: string, now: string): string {
  return page(
    "A different semantic model",
    `<h1>${escape(title)}</h1>
     <div class="note stop">
       <p><strong>This report was saved against a different semantic model.</strong></p>
       <p>Saved for <code class="rule">${escape(savedFor)}</code>, and this server is serving
       <code class="rule">${escape(now)}</code>.</p>
       <p>It has not been run. Names that happen to match across two models are not the same
       measures, and treating them as such is how a report quietly starts meaning something else.</p>
     </div>
     <p class="question">Start the server against the model it was saved for, or
     <a href="/">build it again</a> here.</p>`,
  );
}

function brokenReport(title: string, lines: string[], spec: unknown): string {
  return page(
    "Report no longer valid",
    `<h1>${escape(title)}</h1>
     <div class="note stop">
       <p><strong>This report refers to things the semantic model no longer has.</strong></p>
       <ul class="errors">${lines.map((l) => `<li>${escape(l)}</li>`).join("")}</ul>
       <p>It has not been run. Showing numbers from a report whose definitions have moved
       would be worse than showing none.</p>
     </div>
     <details open><summary>Saved specification</summary><pre>${escape(JSON.stringify(spec, null, 2))}</pre></details>`,
  );
}

function noticeFor(lines: string[]): string {
  return `<div class="note warn" style="max-width:1120px;margin:0 auto 18px">
    <p><strong>The model has changed since this report was saved.</strong></p>
    <ul class="errors">${lines.map((l) => `<li>${escape(l)}</li>`).join("")}</ul>
  </div>`;
}
