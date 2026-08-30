import "dotenv/config";

/**
 * Which language model to talk to, read from the environment.
 *
 * It lives with the generator because it belongs to it: an application that
 * never generates a spec should not have to know these variables exist.
 */

function opt(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

function req(name: string): string {
  const v = opt(name);
  if (!v) throw new Error(`Missing required environment variable ${name}.`);
  return v;
}

export type LlmProvider = "openai" | "azure";

export const config = {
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
  }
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
