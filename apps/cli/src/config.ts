import "dotenv/config";
import { havePowerBI } from "@ceniy/plumb-powerbi";

/**
 * What the application itself decides: which data source to use.
 *
 * Power BI settings belong to the adapter and language-model settings to the
 * generator, so both are re-exported from where they live rather than restated
 * here. An application that swapped either one should not have to edit this
 * file.
 */

export { havePowerBI };
export { haveLlm, describeLlm, llmSetupHint } from "@ceniy/plumb-generate";

/** "fixture" runs everything against a local star schema. "live" talks to Power BI. */
export type DataMode = "fixture" | "live";

function opt(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

export const config = {
  get dataMode(): DataMode {
    return (opt("DATA_MODE") as DataMode | undefined) ?? "fixture";
  },
} as const;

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
