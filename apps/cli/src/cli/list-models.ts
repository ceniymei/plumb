import { config as pbi } from "@ceniy/plumb-powerbi";
import { havePowerBI } from "../config.js";
import { acquireToken, decodeTokenClaims } from "@ceniy/plumb-powerbi";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";
import { explain401 } from "./diagnose.js";

/**
 * Finds the two GUIDs `.env` needs.
 *
 * They are both readable off the Fabric URL, but only if you know which half of
 * it is which, and getting them the wrong way round produces an
 * "entity cannot be found" that reads like a permissions problem.
 *
 *   npm run models
 */

const args = parseArgs();

interface Group {
  id: string;
  name: string;
}

interface Dataset {
  id: string;
  name: string;
  isRefreshable?: boolean;
}

class ApiFailure extends Error {
  constructor(readonly res: Response, readonly body: string) {
    super(`${res.status} ${res.url}`);
    this.name = "ApiFailure";
  }
}

async function getJson<T>(url: string, accessToken: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  const text = await res.text();
  if (!res.ok) throw new ApiFailure(res, text);
  return JSON.parse(text) as T;
}

/**
 * Returns true when it handled the listing, false when the workspace could not
 * be read and the caller should fall back to enumerating everything.
 */
async function listDatasetsIn(workspaceId: string, accessToken: string): Promise<boolean> {
  let datasets: Dataset[];
  try {
    const res = await getJson<{ value: Dataset[] }>(
      `${pbi.powerbi.apiBase}/groups/${workspaceId}/datasets`,
      accessToken,
    );
    datasets = res.value;
  } catch (err) {
    if (err instanceof ApiFailure) {
      console.log(yellow(`  Could not list datasets in workspace ${workspaceId} (${err.res.status}).`));
      console.log(dim("  Falling back to enumerating every workspace."));
      return false;
    }
    throw err;
  }

  console.log(`\n  workspace ${bold(workspaceId)}`);

  if (datasets.length === 0) {
    console.log(yellow("  No semantic models in this workspace."));
    return true;
  }

  const configured = process.env["PBI_DATASET_ID"]?.toLowerCase();
  let configuredStillExists = false;

  for (const dataset of datasets) {
    const current = dataset.id.toLowerCase() === configured;
    if (current) configuredStillExists = true;
    console.log("");
    console.log(`      ${dataset.name}${current ? dim("   <- the one in .env") : ""}`);
    console.log(`      PBI_DATASET_ID=${green(dataset.id)}`);
  }

  if (configured && !configuredStillExists) {
    console.log("");
    console.log(red(`  PBI_DATASET_ID in .env is ${configured}, which is not in this workspace.`));
    console.log("  Rebuilding a semantic model gives it a new id. Paste one of the ids above.");
  }

  return true;
}

async function main(): Promise<void> {
  heading("Workspaces and semantic models you can reach");

  // Ask only for what this run actually needs. Requesting Workspace.Read.All up
  // front is worse than useless when the app has never been granted it: silent
  // acquisition fails on the unconsented scope and MSAL drops to an interactive
  // device-code prompt, so the command hangs instead of doing the easy thing.
  const needsWorkspaceScope = !havePowerBI();
  const token = await acquireToken(
    needsWorkspaceScope ? pbi.powerbi.scopes.workspace : pbi.powerbi.scopes.dataset,
  );
  const claims = decodeTokenClaims(token.accessToken);
  console.log(dim(`  signed in as ${String(claims["upn"] ?? claims["preferred_username"] ?? token.account)}`));

  const filter = args.values.get("filter")?.toLowerCase();

  // Listing datasets inside a *known* workspace needs only Dataset.Read.All, the
  // same scope as the data path. Listing workspaces needs more. So when the
  // workspace id is already configured, there is nothing to discover and no
  // extra permission to ask for — which is also the case after a semantic model
  // is rebuilt and its id changes underneath you.
  if (havePowerBI()) {
    const listed = await listDatasetsIn(pbi.powerbi.workspaceId, token.accessToken);
    if (listed) return;
  }

  let groups: { value: Group[] };
  try {
    groups = await getJson<{ value: Group[] }>(`${pbi.powerbi.apiBase}/groups`, token.accessToken);
  } catch (err) {
    if (err instanceof ApiFailure && (err.res.status === 401 || err.res.status === 403)) {
      explain401(err.res, err.body, token.accessToken, "Workspace.Read.All");
      console.log("");
      console.log(bold("  You do not have to fix this."));
      console.log("  This command is a convenience; the pipeline itself never lists workspaces.");
      console.log("  Both ids are in the Fabric URL - see the README, or:");
      console.log("");
      console.log("    open the workspace   .../groups/" + green("<PBI_WORKSPACE_ID>") + "/list");
      console.log("    open the model       .../datasets/" + green("<PBI_DATASET_ID>") + "/details");
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  for (const group of groups.value) {
    if (filter && !group.name.toLowerCase().includes(filter)) continue;

    let datasets: Dataset[] = [];
    try {
      const res = await getJson<{ value: Dataset[] }>(
        `${pbi.powerbi.apiBase}/groups/${group.id}/datasets`,
        token.accessToken,
      );
      datasets = res.value;
    } catch {
      console.log(`\n  ${bold(group.name)}  ${dim(group.id)}`);
      console.log(red("    (cannot list datasets here)"));
      continue;
    }

    if (datasets.length === 0) continue;

    console.log(`\n  ${bold(group.name)}`);
    console.log(`  PBI_WORKSPACE_ID=${green(group.id)}`);
    console.log(`  PBI_WORKSPACE_NAME=${group.name}`);
    for (const dataset of datasets) {
      console.log(`      ${dataset.name}`);
      console.log(`      PBI_DATASET_ID=${green(dataset.id)}`);
    }
  }

  console.log("");
  console.log(dim("  Copy the pair you want into .env."));
}

main().catch(fail);
