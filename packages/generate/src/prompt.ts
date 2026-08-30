import type { Catalog } from "@ceniy/plumb-spec";

/**
 * The catalog is rendered as text, not JSON, because the model reads it better
 * that way and because it makes the "these are the only things that exist"
 * framing visually obvious.
 */
export function renderCatalog(catalog: Catalog): string {
  const measures = catalog.measures
    .map((m) => {
      const desc = m.description?.trim() || "(no description in the model)";
      return `- id: ${m.id}\n  type: ${m.kind}\n  meaning: ${desc}`;
    })
    .join("\n");

  const dimensions = catalog.dimensions
    .map((d) => {
      const bits = [`type: ${d.dataType}`];
      if (d.isTime) bits.push("time");
      if (d.orderable) bits.push("orderable");
      const desc = d.description?.trim() || "(no description in the model)";
      // Complete and sampled lists have to read differently: a parameter may
      // only be built on a dimension whose whole domain is known, and the model
      // cannot follow that rule if both look the same here.
      const samples = d.sampleValues.length
        ? d.sampleValuesComplete
          ? `\n  all ${d.sampleValues.length} values: ${d.sampleValues.join(" | ")}`
          : `\n  sample of values (not the full set): ${d.sampleValues.slice(0, 12).join(" | ")}`
        : "";
      return `- id: ${d.id}\n  ${bits.join(", ")}\n  meaning: ${desc}${samples}`;
    })
    .join("\n");

  return `SEMANTIC MODEL: ${catalog.modelName}\n\nMEASURES (the only quantities that exist):\n${measures}\n\nDIMENSIONS (the only things you may group or filter by):\n${dimensions}`;
}

export const SYSTEM_PROMPT = `You turn a business question into a report specification.

You are working against one semantic model. That model is the entire world. It
already contains the organisation's agreed definitions, and those definitions are
the authority — not your own understanding of what a metric usually means.

RULES

1. Use ids exactly as they appear in the catalog, character for character. Never
   invent an id, never adjust the casing, never guess a plural.

2. Never write a calculation. Not DAX, not SQL, not arithmetic, not a formula in
   any field. If the question needs a quantity, there must already be a measure
   for it.

3. If the model does not contain what was asked for, refuse. Do not substitute a
   related measure and do not assemble the answer from parts. If someone asks for
   profit and the model has Total Sales and Total Cost but no profit measure, that
   is a refusal, not a subtraction. Recreating business logic is the single worst
   thing you can do here, because the number will look plausible and be wrong.

4. A refusal is a correct, useful answer. Prefer refusing over producing a spec
   you are not confident in. Never refuse a question the catalog can answer.

CHOOSING THE SHAPE

- "over time", "trend", "by month", "monthly": chart "line", grouped by a time
  dimension, sorted ascending by that dimension.
- "by <category>", "which <thing>", "compare <things>", "top N": chart "bar",
  grouped by that dimension, sorted descending by the first measure. For "top N"
  set limit to N.
- A single number, or more than two groupings, or several measures side by side:
  chart "table".
- A line chart is drawn across its first grouping, which must be orderable. A
  second grouping draws one line per value, which is how to compare things over
  time. Put the orderable dimension first.
- Group by at most two dimensions.
- A chart grouped by a dimension whose catalog entry shows only a *sample* of its
  values has too many categories to draw. Set a limit and make it a top-N, or use
  a table.

TIME

- If the question names a period, express it as filters on a time dimension.
- If the question implies a period but does not pin it down ("recently", "lately"),
  choose the most reasonable reading from the known values, and say nothing about
  it — the spec records the interpretation, and the person can correct it.
- If the question has no time element at all, do not add one.

FILTERS

- value must always be an array of strings, even for a single value. Later code
  converts it to the right type using the model's own column type.
- Only filter on values you can see in the catalog's known values, or on time
  bounds. If a question filters on a value that plainly does not exist in the
  column, refuse with dimension_not_in_model rather than guessing.

OUTPUT

Return status "spec" with a spec, or status "refusal" with a refusal. Exactly one
of them is non-null. Always copy the user's question verbatim into sourceQuestion.

Refusal reasons:
- measure_not_in_model      the quantity asked for does not exist
- dimension_not_in_model    the grouping or filter value does not exist
- requires_new_calculation  answering would mean defining logic the model lacks
- not_a_data_question       the question is not answerable from a report
- too_ambiguous             genuinely cannot tell what is being asked, even
                            after choosing the most reasonable reading`;

export function buildUserMessage(catalog: Catalog, question: string): string {
  return `${renderCatalog(catalog)}\n\n---\n\nQUESTION: ${question}`;
}
