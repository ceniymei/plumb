import { config } from "../config.js";
import { getDefinition, decodePart } from "../fabric.js";
import { parseTmdl, type TmdlModel } from "./tmdl.js";

/**
 * Strategy B — Fabric REST item definition, returned as TMDL.
 *
 * Richest metadata by a wide margin: descriptions, format strings, hidden flags,
 * sort-by columns. The catch is the permission it needs, which is why checklist
 * 2.2 exists — if this only works for an admin, metadata has to be fetched once
 * by a service identity and cached, and someone has to decide whether every user
 * may see the full measure list.
 */

export interface FabricTmdlResult {
  works: boolean;
  model: TmdlModel | null;
  files: Array<{ path: string; content: string }>;
  failure: string | null;
}

export async function fetchTmdlDefinition(
  accessToken: string,
  workspaceId = config.powerbi.workspaceId,
  datasetId = config.powerbi.datasetId,
): Promise<FabricTmdlResult> {
  try {
    const parts = await getDefinition(accessToken, workspaceId, datasetId);
    const files = parts
      .filter((p) => p.path.endsWith(".tmdl"))
      .map((p) => ({ path: p.path, content: decodePart(p) }));

    if (files.length === 0) {
      return { works: false, model: null, files: [], failure: "Definition returned no .tmdl parts." };
    }

    return { works: true, model: parseTmdl(files), files, failure: null };
  } catch (err) {
    return { works: false, model: null, files: [], failure: String(err) };
  }
}
