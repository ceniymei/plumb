/**
 * Structured-output schema for a v0.2 report.
 *
 * Strict mode dislikes wide unions and discriminated variants, so every block
 * carries every field and the irrelevant ones are null. Deterministic code then
 * narrows each block to its real shape. That is uglier to read and far harder to
 * get subtly wrong than asking the model to pick a variant.
 */
export const REPORT_RESPONSE_SCHEMA = {
  name: "report_or_refusal",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["status", "report", "refusal"],
    properties: {
      status: { type: "string", enum: ["report", "refusal"] },
      report: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["title", "subtitle", "parameter", "filters", "blocks"],
            properties: {
              title: { type: "string" },
              subtitle: { anyOf: [{ type: "string" }, { type: "null" }] },
              parameter: {
                anyOf: [
                  {
                    type: "object",
                    additionalProperties: false,
                    required: ["field", "label"],
                    properties: { field: { type: "string" }, label: { type: "string" } },
                  },
                  { type: "null" },
                ],
              },
              filters: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["field", "op", "value"],
                  properties: {
                    field: { type: "string" },
                    op: { type: "string", enum: ["eq", "in", "gte", "lte"] },
                    value: { type: "array", items: { type: "string" } },
                  },
                },
              },
              blocks: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["type", "title", "width", "chart", "measures", "groupBy", "filters", "sort", "limit"],
                  properties: {
                    type: { type: "string", enum: ["kpi", "chart", "table"] },
                    title: { type: "string" },
                    width: { type: "string", enum: ["full", "half", "third"] },
                    /** Only read when type is "chart". */
                    chart: { anyOf: [{ type: "string", enum: ["bar", "line", "donut"] }, { type: "null" }] },
                    measures: { type: "array", items: { type: "string" } },
                    groupBy: { type: "array", items: { type: "string" } },
                    filters: {
                      type: "array",
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["field", "op", "value"],
                        properties: {
                          field: { type: "string" },
                          op: { type: "string", enum: ["eq", "in", "gte", "lte"] },
                          value: { type: "array", items: { type: "string" } },
                        },
                      },
                    },
                    sort: {
                      anyOf: [
                        {
                          type: "object",
                          additionalProperties: false,
                          required: ["by", "direction"],
                          properties: {
                            by: { type: "string" },
                            direction: { type: "string", enum: ["asc", "desc"] },
                          },
                        },
                        { type: "null" },
                      ],
                    },
                    limit: { anyOf: [{ type: "integer" }, { type: "null" }] },
                  },
                },
              },
            },
          },
          { type: "null" },
        ],
      },
      refusal: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["reason", "message", "missing"],
            properties: {
              reason: {
                type: "string",
                enum: [
                  "measure_not_in_model",
                  "dimension_not_in_model",
                  "requires_new_calculation",
                  "not_a_data_question",
                  "too_ambiguous",
                ],
              },
              message: { type: "string" },
              missing: { type: "array", items: { type: "string" } },
            },
          },
          { type: "null" },
        ],
      },
    },
  },
} as const;

export interface WireReportFilter {
  field: string;
  op: "eq" | "in" | "gte" | "lte";
  value: string[];
}

export interface WireBlock {
  type: "kpi" | "chart" | "table";
  title: string;
  width: "full" | "half" | "third";
  chart: "bar" | "line" | "donut" | null;
  measures: string[];
  groupBy: string[];
  filters: WireReportFilter[];
  sort: { by: string; direction: "asc" | "desc" } | null;
  limit: number | null;
}

export interface WireReport {
  title: string;
  subtitle: string | null;
  parameter: { field: string; label: string } | null;
  filters: WireReportFilter[];
  blocks: WireBlock[];
}

export interface WireReportResponse {
  status: "report" | "refusal";
  report: WireReport | null;
  refusal: { reason: string; message: string; missing: string[] } | null;
}
