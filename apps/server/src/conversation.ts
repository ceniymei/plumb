import { randomUUID } from "node:crypto";
import type { Catalog, ReportDoc, SpecChange } from "@ceniy/plumb-spec";
import { diffReports, formatErrors, validateReport, type ValidationError } from "@ceniy/plumb-spec";
import { generateReport, refineReport } from "@ceniy/plumb-generate";

/**
 * A conversation about one report.
 *
 * The state is the current specification and what each turn did to it — not a
 * transcript. A transcript would invite the model to reinterpret the whole
 * history on every turn; a specification is a single, inspectable thing that
 * either survives validation or does not.
 *
 * A turn that fails leaves the previous specification standing. A refinement is
 * an edit, and a rejected edit is not a reason to lose the report.
 */

export interface Turn {
  message: string;
  outcome: "created" | "changed" | "refused" | "rejected" | "no-change" | "failed";
  /** Computed from the two specs, never described by the model. */
  changes: SpecChange[];
  /** Present when the model declined, or validation did. */
  note: string | null;
  elapsedMs: number;
}

export interface Conversation {
  id: string;
  turns: Turn[];
  spec: ReportDoc | null;
  startedAt: string;
  /**
   * The saved report this began from, when it did.
   *
   * Saving back to it is an update rather than a collision, which is the
   * difference between "you asked to edit this" and "you happened to pick a
   * name someone else used".
   */
  originId?: string;
}

const conversations = new Map<string, Conversation>();

export function startConversation(seed?: { spec: ReportDoc; originId: string; note: string | null }): Conversation {
  const c: Conversation = {
    id: randomUUID(),
    turns: seed
      ? [{ message: `Opened “${seed.originId}”`, outcome: "created", changes: [], note: seed.note, elapsedMs: 0 }]
      : [],
    spec: seed?.spec ?? null,
    startedAt: new Date().toISOString(),
    ...(seed ? { originId: seed.originId } : {}),
  };
  conversations.set(c.id, c);
  return c;
}

export function getConversation(id: string): Conversation | null {
  return conversations.get(id) ?? null;
}

function refusalNote(reason: string, message: string): string {
  return `${message} (${reason})`;
}

function rejectionNote(errors: ValidationError[]): string {
  return `The change did not pass validation, so the report is unchanged.\n${formatErrors(errors)}`;
}

/**
 * The model could not be reached at all.
 *
 * A network hiccup, a rate limit, a key that expired this morning. None of them
 * are a reason to lose the report: the previous specification is still valid,
 * still on the screen, and the reader can simply ask again. Letting this escape
 * takes the whole page down and replaces a working report with the word
 * "Internal error", which is the worst possible answer to a dropped packet.
 */
function failureNote(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return `The language model could not be reached, so nothing was changed. Ask again.\n${detail}`;
}

/**
 * One message.
 *
 * Generation when there is nothing yet, refinement when there is. Both produce a
 * candidate, and both go through the same validation before anything is kept —
 * a conversational path into the system must not be a way around the rules.
 */
export async function send(conversation: Conversation, message: string, catalog: Catalog): Promise<Turn> {
  const started = Date.now();
  const previous = conversation.spec;

  let result;
  try {
    result = previous
      ? await refineReport(catalog, previous, message)
      : await generateReport(catalog, message);
  } catch (err) {
    const turn: Turn = {
      message,
      outcome: "failed",
      changes: [],
      note: failureNote(err),
      elapsedMs: Date.now() - started,
    };
    conversation.turns.push(turn);
    return turn;
  }

  if (result.status === "refusal") {
    const turn: Turn = {
      message,
      outcome: "refused",
      changes: [],
      note: refusalNote(result.refusal.reason, result.refusal.message),
      elapsedMs: Date.now() - started,
    };
    conversation.turns.push(turn);
    return turn;
  }

  const validation = validateReport(result.candidate, catalog);
  if (!validation.ok) {
    const turn: Turn = {
      message,
      outcome: "rejected",
      changes: [],
      note: rejectionNote(validation.errors),
      elapsedMs: Date.now() - started,
    };
    conversation.turns.push(turn);
    return turn;
  }

  const changes = previous ? diffReports(previous, validation.report, catalog) : [];
  conversation.spec = validation.report;

  const turn: Turn = {
    message,
    outcome: previous ? (changes.length > 0 ? "changed" : "no-change") : "created",
    changes,
    // Silence after an edit means the model understood the words and changed
    // nothing, which the reader needs told rather than left to notice.
    note: previous && changes.length === 0 ? "Nothing in the report changed." : null,
    elapsedMs: Date.now() - started,
  };
  conversation.turns.push(turn);
  return turn;
}
