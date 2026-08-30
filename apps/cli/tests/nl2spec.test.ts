import { describe, expect, it } from "vitest";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { renderCatalog, SYSTEM_PROMPT, buildUserMessage } from "../src/nl2spec/prompt.js";
import { wireToSpecCandidate } from "../src/nl2spec/generate.js";
import type { WireSpec } from "../src/nl2spec/wire-schema.js";
import { validateSpec } from "@ceniy/plumb-spec";

const catalog = buildFixtureCatalog();

describe("the prompt shows the model exactly what exists", () => {
  const rendered = renderCatalog(catalog);

  it("lists every measure id", () => {
    for (const measure of catalog.measures) expect(rendered).toContain(measure.id);
  });

  it("lists every dimension id", () => {
    for (const dim of catalog.dimensions) expect(rendered).toContain(dim.id);
  });

  it("says out loud when a measure has no description, rather than hiding the gap", () => {
    expect(rendered).toContain("(no description in the model)");
  });

  it("passes known values through so the model does not have to guess them", () => {
    expect(rendered).toContain("Central Europe");
    expect(rendered).toContain("Food Service");
  });

  it("instructs refusal over reconstruction", () => {
    expect(SYSTEM_PROMPT).toMatch(/never write a calculation/i);
    expect(SYSTEM_PROMPT).toMatch(/refusal is a correct, useful answer/i);
    for (const reason of [
      "measure_not_in_model",
      "dimension_not_in_model",
      "requires_new_calculation",
      "not_a_data_question",
      "too_ambiguous",
    ]) {
      expect(SYSTEM_PROMPT).toContain(reason);
    }
  });

  it("puts the question after the catalog", () => {
    const message = buildUserMessage(catalog, "sales by region");
    expect(message.indexOf("QUESTION:")).toBeGreaterThan(message.indexOf("MEASURES"));
  });
});

function wire(partial: Partial<WireSpec> = {}): WireSpec {
  return {
    specVersion: "0.1",
    chart: "bar",
    measures: ["Total Sales"],
    groupBy: ["Region.Region"],
    filters: [],
    sort: null,
    limit: null,
    sourceQuestion: "whatever the model felt like writing",
    ...partial,
  };
}

describe("wire form is converted in code, not by the model", () => {
  it("restores numbers on numeric columns", () => {
    const candidate = wireToSpecCandidate(
      wire({ filters: [{ field: "Date.Year", op: "eq", value: ["2025"] }] }),
      catalog,
      "sales by region in 2025",
    ) as { filters: Array<{ value: unknown }> };
    expect(candidate.filters[0]!.value).toBe(2025);
  });

  it("keeps a list for `in` and a scalar for `eq`", () => {
    const candidate = wireToSpecCandidate(
      wire({
        filters: [
          { field: "Channel.Channel", op: "in", value: ["Retail", "Food Service"] },
          { field: "Region.Region", op: "eq", value: ["West"] },
        ],
      }),
      catalog,
      "q",
    ) as { filters: Array<{ value: unknown }> };

    expect(candidate.filters[0]!.value).toEqual(["Retail", "Food Service"]);
    expect(candidate.filters[1]!.value).toBe("West");
  });

  it("uses the user's question, not the model's echo of it", () => {
    const candidate = wireToSpecCandidate(wire(), catalog, "the real question") as { sourceQuestion: string };
    expect(candidate.sourceQuestion).toBe("the real question");
  });

  it("produces something the validator accepts", () => {
    const candidate = wireToSpecCandidate(
      wire({ filters: [{ field: "Date.Year", op: "eq", value: ["2025"] }] }),
      catalog,
      "sales by region in 2025",
    );
    expect(validateSpec(candidate, catalog).ok).toBe(true);
  });

  it("does not launder an invented measure past validation", () => {
    const candidate = wireToSpecCandidate(wire({ measures: ["Net Profit"] }), catalog, "profit by region");
    const result = validateSpec(candidate, catalog);
    expect(result.ok).toBe(false);
  });
});
