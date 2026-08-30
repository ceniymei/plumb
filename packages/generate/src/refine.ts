import type { Catalog } from "@ceniy/plumb-spec";
import type { ReportDoc } from "@ceniy/plumb-spec";
import { RefusalSchema, type Refusal } from "@ceniy/plumb-spec";
import { REPORT_RESPONSE_SCHEMA, type WireReportResponse } from "./report-schema.js";
import { wireToReportCandidate } from "./generate-report.js";
import { renderCatalog } from "./prompt.js";
import { complete } from "./client.js";

/**
 * Changing an existing report, rather than building a new one.
 *
 * "Make it monthly", "add margin", "only Europe" are edits to a specification
 * that already exists. Regenerating from scratch would throw away every earlier
 * decision and re-derive it from a sentence that never mentioned most of them —
 * the reader would watch their report quietly change in ways they did not ask
 * for. So the current spec goes in, and the changed spec comes out.
 *
 * This is also what makes an ambiguous first question workable. Generation may
 * guess; the reader sees exactly what was guessed, and says the one sentence
 * that fixes it.
 */

export const REFINE_SYSTEM_PROMPT = `You are editing a report specification that already exists.

The reader is looking at the report and has asked for a change. Apply that
change and nothing else. Everything they did not mention stays exactly as it is:
same blocks, same order, same titles, same widths, same filters.

RULES

1. Use ids exactly as they appear in the catalog. Never invent one.

2. Never write a calculation. If the change needs a quantity, there must already
   be a measure for it. If there is not, refuse — do not assemble one from parts.

3. Change as little as possible. "Add margin" adds a measure; it does not
   restructure the page. "By month instead" changes a grouping; it does not
   change the measures. A reader who asked for one thing and received five has
   lost control of their own report.

4. If the change cannot be made from the catalog, refuse and say what is missing.
   The reader keeps the report they had.

5. If a block's measures change, its title must still describe what it shows. A
   title naming a measure the block no longer reads is worse than a stale one.

6. Removing something is a valid change. "Drop the table", "no need for the
   returns chart" means returning a report with that block gone.

OUTPUT

Return the complete report, not a patch — every block, including the ones you
did not touch. Set "parameter" to null unless the reader is meant to choose a
value. Filter values are always an array of strings.

Refusal reasons:
- measure_not_in_model      the quantity asked for does not exist
- dimension_not_in_model    the grouping or filter value does not exist
- requires_new_calculation  the change would mean defining logic the model lacks
- not_a_data_question       the message is not a change to this report
- too_ambiguous             cannot tell what change is being asked for`;

export function buildRefineMessage(catalog: Catalog, current: ReportDoc, message: string): string {
  return `${renderCatalog(catalog)}

---

THE REPORT AS IT STANDS:

${JSON.stringify(current, null, 2)}

---

THE READER ASKS: ${message}`;
}

export type RefineResult =
  | { status: "report"; candidate: unknown; elapsedMs: number }
  | { status: "refusal"; refusal: Refusal; elapsedMs: number };

export async function refineReport(
  catalog: Catalog,
  current: ReportDoc,
  message: string,
): Promise<RefineResult> {
  const started = Date.now();

  const content = await complete({
    system: REFINE_SYSTEM_PROMPT,
    user: buildRefineMessage(catalog, current, message),
    schema: REPORT_RESPONSE_SCHEMA,
  });

  const elapsedMs = Date.now() - started;
  const wire = JSON.parse(content) as WireReportResponse;

  if (wire.status === "refusal" || (!wire.report && wire.refusal)) {
    return {
      status: "refusal",
      refusal: RefusalSchema.parse(
        wire.refusal ?? { reason: "too_ambiguous", message: "No change produced.", missing: [] },
      ),
      elapsedMs,
    };
  }

  if (!wire.report) throw new Error('Model returned status "report" with a null report.');

  // The question stays the one that started the report; the refinement is a
  // change to it, not a replacement for it.
  return {
    status: "report",
    candidate: wireToReportCandidate(wire.report, catalog, current.sourceQuestion),
    elapsedMs,
  };
}
