import "dotenv/config";
import { havePowerBI } from "@ceniy/plumb-powerbi";

export { havePowerBI };

function opt(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

function req(name: string): string {
  const v = opt(name);
  if (!v) throw new Error(`Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`);
  return v;
}

/** "fixture" runs the whole pipeline against a local star schema. "live" talks to Power BI. */
export type DataMode = "fixture" | "live";
export type LlmProvider = "openai" | "azure";

export const config = {
  get dataMode(): DataMode {
    return (opt("DATA_MODE") as DataMode | undefined) ?? "fixture";
  },

  llm: {
    /**
     * Which API the spec generator talks to. Both are kept working because the
     * choice is usually a procurement decision, not a technical one, and it can
     * change after the POC without anything else moving.
     */
    get provider(): LlmProvider {
      const explicit = opt("LLM_PROVIDER") as LlmProvider | undefined;
      if (explicit) return explicit;
      if (opt("OPENAI_API_KEY")) return "openai";
      if (opt("AZURE_OPENAI_API_KEY")) return "azure";
      return "openai";
    },
    openai: {
      get apiKey() { return req("OPENAI_API_KEY"); },
      /** Needs to support strict structured outputs. */
      get model() { return opt("OPENAI_MODEL") ?? "gpt-4.1"; },
      /** For a gateway or proxy in front of the API. */
      get baseUrl() { return opt("OPENAI_BASE_URL"); },
    },
    azure: {
      get endpoint() { return req("AZURE_OPENAI_ENDPOINT"); },
      get apiKey() { return req("AZURE_OPENAI_API_KEY"); },
      get deployment() { return req("AZURE_OPENAI_DEPLOYMENT"); },
      get apiVersion() { return opt("AZURE_OPENAI_API_VERSION") ?? "2024-10-21"; },
    },
  },

} as const;

export function haveLlm(): boolean {
  if (config.llm.provider === "openai") return Boolean(opt("OPENAI_API_KEY"));
  return Boolean(opt("AZURE_OPENAI_ENDPOINT") && opt("AZURE_OPENAI_API_KEY") && opt("AZURE_OPENAI_DEPLOYMENT"));
}

export function describeLlm(): string {
  return config.llm.provider === "openai"
    ? `openai / ${config.llm.openai.model}`
    : `azure / ${config.llm.azure.deployment}`;
}

/** What to tell someone whose generation step cannot run. */
export function llmSetupHint(): string {
  return config.llm.provider === "openai"
    ? "Set OPENAI_API_KEY in .env (and OPENAI_MODEL if you do not want the default)."
    : "Set AZURE_OPENAI_ENDPOINT, AZURE_OPENAI_API_KEY and AZURE_OPENAI_DEPLOYMENT in .env.";
}

/**
 * Falling back to fixture data when live was asked for is the one failure mode
 * that looks like success: charts render, numbers appear, and none of it came
 * from the semantic model. So say which mode is in force, and refuse to guess.
 */
export function resolveDataMode(): DataMode {
  if (config.dataMode !== "live") return "fixture";
  if (havePowerBI()) return "live";

  const missing = ["PBI_WORKSPACE_ID", "PBI_DATASET_ID"].filter((n) => !opt(n));
  if (!opt("PBI_ACCESS_TOKEN") && !(opt("PBI_TENANT_ID") && opt("PBI_CLIENT_ID"))) {
    missing.push("either PBI_ACCESS_TOKEN, or both PBI_TENANT_ID and PBI_CLIENT_ID");
  }
  throw new Error(
    `DATA_MODE=live but ${missing.join(", ")} not set.\n` +
      "Run `npm run models` to print the workspace and dataset ids, or set DATA_MODE=fixture to work offline.",
  );
}
