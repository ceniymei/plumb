import { readFileSync, writeFileSync, existsSync } from "node:fs";
import type { Catalog } from "./types/catalog.js";

export const DEFAULT_CATALOG_PATH = "out/catalog.json";

export function saveCatalog(catalog: Catalog, path = DEFAULT_CATALOG_PATH): void {
  writeFileSync(path, JSON.stringify(catalog, null, 2), "utf8");
}

export function loadCatalog(path = DEFAULT_CATALOG_PATH): Catalog {
  if (!existsSync(path)) {
    throw new Error(`No catalog at ${path}. Run \`npm run catalog\` first, or pass --catalog <path>.`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as Catalog;
}

export function catalogExists(path = DEFAULT_CATALOG_PATH): boolean {
  return existsSync(path);
}
