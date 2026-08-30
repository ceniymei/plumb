import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import type { Catalog } from "@ceniy/plumb-spec";
import { DEFAULT_CATALOG_PATH, loadCatalog } from "@ceniy/plumb-spec";
import { resolveDataMode } from "./config.js";

/**
 * The catalog for the current data mode.
 *
 * In fixture mode it is always rebuilt rather than read from disk: it is
 * deterministic and free, and sharing one file with the live catalog means a
 * fixture run silently overwrites a real one — which then fails much later, as
 * a wall of "not in the semantic model" against a spec that was perfectly good.
 */
export function currentCatalog(catalogPath = DEFAULT_CATALOG_PATH): Catalog {
  if (resolveDataMode() === "fixture") return buildFixtureCatalog();
  return loadCatalog(catalogPath);
}
