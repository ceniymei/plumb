/**
 * The JSON schema handed to Azure OpenAI structured outputs.
 *
 * Kept deliberately blunt: filter values are always an array of strings, and the
 * real types are restored afterwards from the model's own column types. Strict
 * structured outputs dislike wide unions, and more importantly a string array is
 * the shape least likely to arrive subtly malformed.
 */
export const SPEC_RESPONSE_SCHEMA = {
  name: "report_spec_or_refusal",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["status", "spec", "refusal"],
    properties: {
      status: { type: "string", enum: ["spec", "refusal"] },
      spec: {
        anyOf: [
          {
            type: "object",
            additionalProperties: false,
            required: ["specVersion", "chart", "measures", "groupBy", "filters", "sort", "limit", "sourceQuestion"],
            properties: {
              specVersion: { type: "string", enum: ["0.1"] },
              chart: { type: "string", enum: ["line", "bar", "table"] },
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
              sourceQuestion: { type: "string" },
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

export interface WireFilter {
  field: string;
  op: "eq" | "in" | "gte" | "lte";
  value: string[];
}

export interface WireSpec {
  specVersion: "0.1";
  chart: "line" | "bar" | "table";
  measures: string[];
  groupBy: string[];
  filters: WireFilter[];
  sort: { by: string; direction: "asc" | "desc" } | null;
  limit: number | null;
  sourceQuestion: string;
}

export interface WireResponse {
  status: "spec" | "refusal";
  spec: WireSpec | null;
  refusal: { reason: string; message: string; missing: string[] } | null;
}
