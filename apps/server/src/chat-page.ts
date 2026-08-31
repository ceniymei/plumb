import { REPORT_CSS, escapeHtml, page as shell } from "@ceniy/plumb-render";
import type { Conversation, Turn } from "./conversation.js";
import { nav, NAV_CSS } from "./pages.js";

/**
 * The conversation, wrapped around a report.
 *
 * A plain form and a full page reload. A message cannot arrive as anything but
 * text, and nothing generated ever becomes markup or code — the invariant that
 * actually matters, and the one every page here keeps.
 *
 * One hand-written script rides along, and it does exactly one thing: say that a
 * turn is in progress. Ten seconds of a bare browser spinner is not something to
 * ship on principle. It is progressive — with scripting off every form still
 * submits and the page still reloads with the answer.
 */

const CHAT_CSS = `${REPORT_CSS}${NAV_CSS}
  .chat { max-width: 1120px; margin: 0 auto 24px; }
  .ask { display: flex; gap: 8px; margin: 0 0 16px; }
  .ask input[type=text] {
    flex: 1; font: inherit; font-size: 15px; padding: 10px 13px;
    border: 1px solid #a9c2da; border-radius: 6px; background: #fff;
  }
  .ask button {
    font: inherit; font-size: 15px; font-weight: 600; padding: 10px 20px;
    border: 1px solid #2f5d8a; border-radius: 6px; background: #2f5d8a; color: #fff; cursor: pointer;
  }
  .ask button.secondary { background: #fff; color: #2f5d8a; }
  .turns { margin-bottom: 18px; }
  .turn { border-left: 3px solid var(--line); padding: 2px 0 2px 13px; margin-bottom: 12px; }
  .turn.refused, .turn.rejected, .turn.failed { border-left-color: var(--stop-line); }
  .turn.no-change { border-left-color: var(--warn-line); }
  .said { font-size: 14.5px; margin: 0 0 3px; }
  .said::before { content: "“"; } .said::after { content: "”"; }
  .did { font-size: 13px; color: var(--muted); margin: 0; }
  .did ul { margin: 3px 0 0; padding-left: 18px; }
  .did li { margin: 1px 0; }
  .did .where { color: var(--faint); }
  .did pre { font-size: 12px; margin: 5px 0 0; }
  .empty { color: var(--muted); font-size: 15px; margin: 0 0 16px; }
  .suggestions { display: flex; flex-wrap: wrap; gap: 7px; margin-bottom: 18px; }
  .suggestions form { display: inline; }
  .suggestions button {
    font: inherit; font-size: 13px; padding: 5px 12px; cursor: pointer;
    border: 1px solid #cfdded; border-radius: 14px; background: #eef3f8; color: #2f5d8a;
  }
  .working {
    display: none; align-items: center; gap: 9px; margin: -8px 0 16px;
    font-size: 13.5px; color: #5b7fa3;
  }
  .working.on { display: flex; }
  .working .dot {
    width: 9px; height: 9px; border-radius: 50%; background: #2f5d8a;
    animation: pulse 1.1s ease-in-out infinite;
  }
  @keyframes pulse { 0%, 100% { opacity: .25 } 50% { opacity: 1 } }
  form[data-slow] button[disabled], form[data-slow] input[readonly] { opacity: .55; cursor: default; }
`;

function turnView(turn: Turn): string {
  const detail =
    turn.note !== null
      ? `<pre>${escapeHtml(turn.note)}</pre>`
      : turn.changes.length > 0
        ? `<ul>${turn.changes
            .map((c) => `<li><span class="where">${escapeHtml(c.where)}</span> — ${escapeHtml(c.text)}</li>`)
            .join("")}</ul>`
        : "";

  const headline =
    turn.outcome === "created"
      ? "built the report"
      : turn.outcome === "changed"
        ? "changed:"
        : turn.outcome === "refused"
          ? "declined:"
          : turn.outcome === "rejected"
            ? "blocked before running:"
            : turn.outcome === "failed"
              ? "could not reach the model:"
              : "understood, but nothing changed";

  return `<div class="turn ${turn.outcome}">
    <p class="said">${escapeHtml(turn.message)}</p>
    <div class="did">${escapeHtml(headline)}${detail}</div>
  </div>`;
}

/**
 * The one script on this page.
 *
 * A turn takes several seconds — almost all of it the language model, not the
 * query — and a form post that long shows the reader nothing but a browser
 * spinner. This says what is happening and roughly why it is slow.
 *
 * It is progressive: with scripting off, every form still submits and the page
 * still reloads with the answer. Nothing here is required for the page to work,
 * and nothing generated reaches it — the same footing as the parameter switcher.
 */
function workingScript(): string {
  return `<script>
(function () {
  document.querySelectorAll("form[data-slow]").forEach(function (form) {
    form.addEventListener("submit", function () {
      var note = document.getElementById("working");
      if (note) note.className = "working on";
      // Buttons only. A disabled input is not submitted, so disabling the
      // message and the conversation id would post an empty form — the request
      // would come back instantly having done nothing at all.
      form.querySelectorAll("button").forEach(function (el) { el.disabled = true; });
      form.querySelectorAll("input[type=text]").forEach(function (el) { el.readOnly = true; });
    });
  });
})();
</script>`;
}

function workingNote(conversation: Conversation): string {
  const what = conversation.spec ? "Working out the change" : "Building the report";
  return `<div class="working" id="working">
    <span class="dot"></span>
    <span>${escapeHtml(what)} — this is the language model, and it takes a few seconds. The query itself is fast.</span>
  </div>`;
}

function askForm(conversation: Conversation): string {
  const placeholder = conversation.spec
    ? "change it — “by month instead”, “add margin”, “only Europe”"
    : "ask for a report — “how is each category performing?”";

  // Reopened from a saved report: offer its name back, so keeping the change is
  // one click and saving elsewhere is still one edit away.
  const saveValue = conversation.originId ? ` value="${escapeHtml(conversation.originId)}"` : "";
  const saveLabel = conversation.originId ? `Save to “${escapeHtml(conversation.originId)}”` : "Save";

  const save = conversation.spec
    ? `<form class="ask" method="post" action="/save" style="margin-top:-8px">
         <input type="hidden" name="conversation" value="${escapeHtml(conversation.id)}">
         <input type="text" name="id"${saveValue} placeholder="save it as… “2016 product performance”">
         <button class="secondary" type="submit">${saveLabel}</button>
       </form>`
    : "";

  return `<form class="ask" method="post" action="/chat" data-slow>
      <input type="hidden" name="conversation" value="${escapeHtml(conversation.id)}">
      <input type="text" name="message" placeholder="${escapeHtml(placeholder)}" autofocus required>
      <button type="submit">Send</button>
    </form>${save}`;
}

function suggestions(conversation: Conversation): string {
  if (conversation.spec) return "";
  const examples = [
    "How is each product category performing?",
    "Where does revenue come from and where is the margin?",
    "What is our net profit by region?",
  ];
  return `<div class="suggestions">${examples
    .map(
      (e) => `<form method="post" action="/chat" data-slow>
        <input type="hidden" name="conversation" value="${escapeHtml(conversation.id)}">
        <input type="hidden" name="message" value="${escapeHtml(e)}">
        <button type="submit">${escapeHtml(e)}</button>
      </form>`,
    )
    .join("")}</div>`;
}

/** The conversation panel, to sit above a rendered report or on its own. */
export function chatPanel(conversation: Conversation): string {
  const turns = conversation.turns.length
    ? `<div class="turns">${conversation.turns.map(turnView).join("")}</div>`
    : `<p class="empty">Ask for a report. The specification behind it stays visible, and every
       change is listed as it happens — including the ones that were assumed rather than asked for.</p>`;

  return `<div class="chat">${turns}${suggestions(conversation)}${askForm(conversation)}${workingNote(conversation)}</div>${workingScript()}`;
}

export function chatPage(conversation: Conversation, reportHtml: string | null): string {
  if (reportHtml) {
    // Splice the panel into the rendered report, so both scroll as one page.
    return reportHtml.replace("<main>", `<main>${nav("ask")}${chatPanel(conversation)}`);
  }
  return shell(
    "Ask for a report",
    `${nav("ask")}<div style="max-width:1120px;margin:0 auto">
       <span class="badge">User-built · not an approved report</span>
       <h1>Ask for a report</h1>
     </div>${chatPanel(conversation)}`,
    CHAT_CSS,
  );
}

export const CHAT_STYLES = CHAT_CSS;
