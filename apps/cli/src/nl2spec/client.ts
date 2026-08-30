import OpenAI, { AzureOpenAI } from "openai";
import { config } from "../config.js";

/**
 * The one place that talks to a language model.
 *
 * OpenAI and Azure OpenAI speak the same wire format, so the only difference is
 * construction and what "model" means — a model name on one, a deployment name
 * on the other.
 */

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (client) return client;

  if (config.llm.provider === "azure") {
    client = new AzureOpenAI({
      endpoint: config.llm.azure.endpoint,
      apiKey: config.llm.azure.apiKey,
      apiVersion: config.llm.azure.apiVersion,
      deployment: config.llm.azure.deployment,
    });
  } else {
    client = new OpenAI({
      apiKey: config.llm.openai.apiKey,
      ...(config.llm.openai.baseUrl ? { baseURL: config.llm.openai.baseUrl } : {}),
    });
  }

  return client;
}

export function modelName(): string {
  return config.llm.provider === "azure" ? config.llm.azure.deployment : config.llm.openai.model;
}

/**
 * Temperature 0 is worth asking for — an evaluation you cannot reproduce tells
 * you much less — but newer models reject the parameter outright rather than
 * ignoring it. Ask once, and if the API says no, stop asking for the rest of the
 * run instead of failing every subsequent call the same way.
 */
let temperatureSupported = true;

/** Whether this process could pin the sampling temperature. Recorded in the eval report. */
export function isDeterministic(): boolean {
  return temperatureSupported;
}

function rejectsTemperature(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /temperature/i.test(message) && /unsupported|does not support|not supported/i.test(message);
}

export interface CompleteArgs {
  system: string;
  user: string;
  /** A strict json_schema definition; the response is always valid JSON against it. */
  schema: unknown;
  temperature?: number;
}

export async function complete(args: CompleteArgs): Promise<string> {
  const request = {
    model: modelName(),
    messages: [
      { role: "system" as const, content: args.system },
      { role: "user" as const, content: args.user },
    ],
    response_format: { type: "json_schema" as const, json_schema: args.schema as never },
  };

  let response;
  try {
    response = await getClient().chat.completions.create(
      temperatureSupported ? { ...request, temperature: args.temperature ?? 0 } : request,
    );
  } catch (err) {
    if (!temperatureSupported || !rejectsTemperature(err)) throw err;
    temperatureSupported = false;
    console.warn(`  note: ${modelName()} does not accept a temperature; running at the model default.`);
    console.warn("  Generation is no longer deterministic, so repeated runs may differ.");
    response = await getClient().chat.completions.create(request);
  }

  const choice = response.choices[0];
  const content = choice?.message?.content;

  if (!content) {
    throw new Error(
      `${config.llm.provider} returned no content (finish_reason=${choice?.finish_reason ?? "unknown"}). ` +
        "A length finish_reason usually means the catalog is too large for the model's output budget.",
    );
  }

  return content;
}
