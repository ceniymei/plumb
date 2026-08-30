import { config as pbi } from "@ceniy/plumb-powerbi";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { acquireToken } from "@ceniy/plumb-powerbi";
import { decodePart, encodePart, getDefinition, updateDefinition, FabricError, type DefinitionPart } from "@ceniy/plumb-powerbi";
import { parseTmdl } from "@ceniy/plumb-powerbi";
import { probeInfoDax } from "@ceniy/plumb-powerbi";
import { acquireTokenSilent } from "@ceniy/plumb-powerbi";
import { bold, dim, fail, green, heading, parseArgs, red, yellow } from "./args.js";

/**
 * Edit the semantic model as TMDL files, without the Fabric web UI.
 *
 *   npm run model pull            fetch the definition into model/
 *   npm run model diff            show what changed since the pull
 *   npm run model push -- --yes   send it back
 *
 * Written as pull / review / push rather than a single "apply" because
 * `updateDefinition` replaces the entire definition. There is no patch
 * semantics and no undo, so the diff is not a nicety — it is the only thing
 * standing between a typo and a model everyone else is using.
 */

const MODEL_DIR = "model";
const MANIFEST = join(MODEL_DIR, ".pulled.json");

/** `.platform` carries the item's display name and type, not its logic. */
const METADATA_PART = ".platform";

interface Manifest {
  workspaceId: string;
  semanticModelId: string;
  pulledAt: string;
  /** sha256 per part path, so a push can report exactly what changed. */
  hashes: Record<string, string>;
  /** Parts that were pulled, in order, so the push sends the full set back. */
  order: string[];
}

const args = parseArgs();

function sha(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function localPath(partPath: string): string {
  return join(MODEL_DIR, ...partPath.split("/"));
}

function partPathOf(localFile: string): string {
  return relative(MODEL_DIR, localFile).split(sep).join("/");
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return entry.startsWith(".pulled") ? [] : [full];
  });
}

function readManifest(): Manifest {
  if (!existsSync(MANIFEST)) {
    throw new Error(`No ${MANIFEST}. Run \`npm run model pull\` first.`);
  }
  return JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
}

async function pull(): Promise<void> {
  heading("Pulling the semantic model definition");

  const token = await acquireToken(pbi.powerbi.scopes.fabricItemWrite);
  console.log(dim(`  as ${token.account}`));
  console.log(dim(`  workspace ${pbi.powerbi.workspaceId}`));
  console.log(dim(`  model     ${pbi.powerbi.datasetId}`));

  const parts = await getDefinition(token.accessToken, pbi.powerbi.workspaceId, pbi.powerbi.datasetId);

  if (existsSync(MODEL_DIR)) rmSync(MODEL_DIR, { recursive: true });
  mkdirSync(MODEL_DIR, { recursive: true });

  const hashes: Record<string, string> = {};

  for (const part of parts) {
    const content = decodePart(part);
    const target = localPath(part.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
    hashes[part.path] = sha(content);
    console.log(`  ${dim(String(content.length).padStart(7))}  ${part.path}`);
  }

  const manifest: Manifest = {
    workspaceId: pbi.powerbi.workspaceId,
    semanticModelId: pbi.powerbi.datasetId,
    pulledAt: new Date().toISOString(),
    hashes,
    order: parts.map((p) => p.path),
  };
  writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2), "utf8");

  console.log("");
  console.log(green(`  ${parts.length} part(s) written to ${bold(MODEL_DIR + "/")}`));
  console.log("  Edit the files, then: " + bold("npm run model diff"));
}

interface Change {
  path: string;
  kind: "modified" | "added" | "deleted";
}

function changes(manifest: Manifest): Change[] {
  const onDisk = new Map<string, string>();
  for (const file of walk(MODEL_DIR)) {
    onDisk.set(partPathOf(file), readFileSync(file, "utf8"));
  }

  const result: Change[] = [];

  for (const [path, hash] of Object.entries(manifest.hashes)) {
    const content = onDisk.get(path);
    if (content === undefined) result.push({ path, kind: "deleted" });
    else if (sha(content) !== hash) result.push({ path, kind: "modified" });
  }
  for (const path of onDisk.keys()) {
    if (!(path in manifest.hashes)) result.push({ path, kind: "added" });
  }

  return result;
}

function diff(): Change[] {
  const manifest = readManifest();
  const found = changes(manifest);

  heading(`Changes since the pull at ${manifest.pulledAt}`);

  if (found.length === 0) {
    console.log(dim("  Nothing changed."));
    return found;
  }

  for (const change of found) {
    const label =
      change.kind === "added" ? green("added   ") : change.kind === "deleted" ? red("deleted ") : yellow("modified");
    console.log(`  ${label}  ${change.path}`);
  }

  return found;
}

async function push(): Promise<void> {
  const manifest = readManifest();

  if (manifest.workspaceId !== pbi.powerbi.workspaceId || manifest.semanticModelId !== pbi.powerbi.datasetId) {
    throw new Error(
      "model/ was pulled from a different workspace or model than .env now points at.\n" +
        `  pulled from  ${manifest.workspaceId} / ${manifest.semanticModelId}\n` +
        `  .env says    ${pbi.powerbi.workspaceId} / ${pbi.powerbi.datasetId}\n` +
        "Pull again before pushing.",
    );
  }

  const found = diff();
  if (found.length === 0 && !args.flags.has("force")) {
    console.log("");
    console.log("  Nothing to push.");
    console.log(dim("  Use --force to re-send an unchanged definition, which makes the service"));
    console.log(dim("  import it again — the remedy when a column was declared before its source"));
    console.log(dim("  column existed, so the binding failed and was never retried."));
    return;
  }

  if (found.length === 0) {
    console.log("");
    console.log(yellow("  Nothing changed; re-sending the definition to force a re-import."));
  }

  if (!args.flags.has("yes")) {
    console.log("");
    console.log(yellow("  Not pushing. This replaces the whole definition of a model other people may be using,"));
    console.log(yellow("  and there is no undo. Re-run with --yes once the list above is what you meant."));
    process.exitCode = 1;
    return;
  }

  // Every part goes back, not just the changed ones: updateDefinition replaces
  // rather than patches, so an omitted part is a deleted part.
  const parts: DefinitionPart[] = [];
  for (const file of walk(MODEL_DIR)) {
    const path = partPathOf(file);
    if (path === METADATA_PART && !args.flags.has("with-metadata")) continue;
    parts.push(encodePart(path, readFileSync(file, "utf8")));
  }

  if (!parts.some((p) => p.path.endsWith(".tmdl"))) {
    throw new Error("Refusing to push: no .tmdl parts found in model/. That would empty the model.");
  }

  heading(`Pushing ${parts.length} part(s)`);
  const token = await acquireToken(pbi.powerbi.scopes.fabricItemWrite);
  console.log(dim(`  as ${token.account}`));

  await updateDefinition(token.accessToken, pbi.powerbi.workspaceId, pbi.powerbi.datasetId, parts);

  console.log(green("  Pushed."));

  await verifyLanded();

  console.log("");
  console.log("  Now re-read the model and check the warnings cleared:");
  console.log("    " + bold("npm run catalog"));
  console.log(dim("  Then pull again, so the next diff is against what the service actually stored."));
}

/**
 * A successful import is not the same as a working model.
 *
 * Declaring a column whose source column does not yet exist imports cleanly,
 * reports success, and leaves the column absent from the running model — and
 * re-importing does not fix it, because the binding is only attempted once.
 * The failure then surfaces much later as "column cannot be found" in a query,
 * a long way from the push that caused it.
 *
 * So: after pushing, ask the running model what it actually has, and compare.
 */
async function verifyLanded(): Promise<void> {
  const token = await acquireTokenSilent(pbi.powerbi.scopes.dataset);
  if (!token) {
    console.log(dim("  (skipping verification - no dataset-scoped token without a fresh sign-in)"));
    return;
  }

  const declared = parseTmdl(
    walk(MODEL_DIR)
      .filter((f) => f.endsWith(".tmdl"))
      .map((f) => ({ path: partPathOf(f), content: readFileSync(f, "utf8") })),
  );

  const live = await probeInfoDax(token.accessToken);
  if (!live.works) {
    console.log(dim("  (skipping verification - INFO.VIEW.* is not available on this model)"));
    return;
  }

  const bare = (row: Record<string, unknown>, name: string): string => {
    for (const key of Object.keys(row)) {
      if (key.replace(/^.*\[/, "").replace(/\]$/, "").toLowerCase() === name.toLowerCase()) {
        return String(row[key] ?? "");
      }
    }
    return "";
  };

  const liveColumns = new Set(live.columns.map((r) => `${bare(r, "Table")}.${bare(r, "Name")}`));
  const liveMeasures = new Set(live.measures.map((r) => bare(r, "Name")));

  const missingColumns = declared.columns
    .filter((c) => !c.isHidden)
    .map((c) => `${c.table}.${c.name}`)
    .filter((id) => !liveColumns.has(id));

  const missingMeasures = declared.measures.filter((m) => !m.isHidden).filter((m) => !liveMeasures.has(m.name));

  if (missingColumns.length === 0 && missingMeasures.length === 0) {
    console.log(green(`  Verified: all ${declared.columns.length} column(s) and ${declared.measures.length} measure(s) are live.`));
    warnMissingLineage(declared);
    return;
  }

  console.log("");
  console.log(red("  The import succeeded but the model does not have everything the definition declares."));
  if (missingColumns.length > 0) console.log(red(`    missing columns:  ${missingColumns.join(", ")}`));
  if (missingMeasures.length > 0) console.log(red(`    missing measures: ${missingMeasures.map((m) => m.name).join(", ")}`));
  console.log("");
  console.log("  For a Direct Lake model this almost always means the source column did not");
  console.log("  exist in the Delta table when the definition was imported. Re-importing does");
  console.log("  not retry the binding; the model has to be refreshed:");
  console.log("");
  console.log("    - in Fabric, the refresh icon next to the model in the workspace list, or");
  console.log("    - " + bold("npm run model refresh") + " once the app has Dataset.ReadWrite.All");
  process.exitCode = 1;
}

/**
 * Reframes the model, which is what makes a Direct Lake table pick up columns
 * added to its Delta table after the definition was imported.
 */
async function refresh(): Promise<void> {
  heading("Refreshing the semantic model");

  const token = await acquireTokenSilent(pbi.powerbi.scopes.datasetWrite);
  if (!token) {
    console.log(red("  No token with Dataset.ReadWrite.All."));
    console.log("");
    console.log("  Add it in Entra: your app -> API permissions -> + Add a permission ->");
    console.log("  Power BI Service -> Delegated -> " + bold("Dataset.ReadWrite.All") + ", then");
    console.log("  " + bold("npm run verify:access -- --signout") + " so a new token is issued.");
    console.log("");
    console.log(dim("  Or click the refresh icon next to the model in the Fabric workspace list,"));
    console.log(dim("  which needs no extra permission and does the same thing."));
    process.exitCode = 1;
    return;
  }

  const url = `${pbi.powerbi.apiBase}/groups/${pbi.powerbi.workspaceId}/datasets/${pbi.powerbi.datasetId}/refreshes`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ type: "full" }),
  });

  if (!res.ok) {
    console.log(red(`  ${res.status}`));
    console.log(dim("  " + (await res.text()).slice(0, 500)));
    process.exitCode = 1;
    return;
  }

  console.log(green("  Refresh requested."));
  console.log(dim("  Reframing is quick for Direct Lake. Check with: npm run catalog"));
}

/**
 * An object without a lineage tag has no identity that survives a rename.
 *
 * Power BI assigns one when it creates an object; hand-authored TMDL does not
 * get one for free. The cost is invisible today and lands much later: a saved
 * report can then only be rebound by name, and a name is exactly what moves.
 */
function warnMissingLineage(declared: { measures: Array<{ name: string; lineageTag: string | null; isHidden: boolean }>; columns: Array<{ table: string; name: string; lineageTag: string | null; isHidden: boolean }> }): void {
  const measures = declared.measures.filter((m) => !m.isHidden && !m.lineageTag).map((m) => m.name);
  const columns = declared.columns
    .filter((c) => !c.isHidden && !c.lineageTag && !/^rownumber/i.test(c.name))
    .map((c) => `${c.table}.${c.name}`);

  if (measures.length === 0 && columns.length === 0) return;

  console.log("");
  console.log(yellow("  No lineageTag on:"));
  if (measures.length) console.log(yellow(`    measures: ${measures.join(", ")}`));
  if (columns.length) console.log(yellow(`    columns:  ${columns.slice(0, 8).join(", ")}${columns.length > 8 ? ", ..." : ""}`));
  console.log("  These have no identity that survives a rename, so a saved spec referencing");
  console.log("  them can only be matched by name. Add `lineageTag: <uuid>` to each.");
}

async function main(): Promise<void> {
  const command = args.positional[0];

  try {
    switch (command) {
      case "pull":
        await pull();
        return;
      case "diff":
        diff();
        return;
      case "push":
        await push();
        return;
      case "refresh":
        await refresh();
        return;
      default:
        console.log("Usage:");
        console.log("  npm run model pull            fetch the TMDL definition into model/");
        console.log("  npm run model diff            show what changed since the pull");
        console.log("  npm run model push -- --yes   replace the model's definition with model/");
        console.log("  npm run model refresh         reframe, so new source columns bind");
        console.log("");
        console.log(dim("  --force           re-send even when nothing changed, to force a re-import"));
        console.log(dim("  --with-metadata   also send .platform (renames the item; off by default)"));
        process.exitCode = command ? 1 : 0;
    }
  } catch (err) {
    if (err instanceof FabricError) {
      console.log("");
      console.log(red(`  ${err.message}`));
      console.log(dim("  " + (err.body.trim() || "(empty body)").slice(0, 1000)));
      if (err.status === 401 || err.status === 403) {
        console.log("");
        console.log("  The Fabric item API needs a scope the read-only pipeline never asks for.");
        console.log("  Add it in Entra: your app -> API permissions -> + Add a permission ->");
        console.log("  Power BI Service -> Delegated -> " + bold("SemanticModel.ReadWrite.All"));
        console.log("  then " + bold("npm run verify:access -- --signout") + " so a new token is issued.");
        console.log("");
        console.log(dim("  If that scope is not offered in your tenant, set FABRIC_WRITE_SCOPES in .env"));
        console.log(dim("  to whichever equivalent it does offer, comma separated."));
      }
      process.exitCode = 1;
      return;
    }
    throw err;
  }
}

main().catch(fail);
