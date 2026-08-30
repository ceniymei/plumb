import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReportDoc, SavedSpec } from "@ceniy/plumb-spec";

/**
 * Saved reports, on disk.
 *
 * Deliberately the dullest possible store: a directory of JSON files. What a
 * report *is* — a spec plus the stable ids it was bound against — is settled in
 * `@ceniy/plumb-spec`, so where it is kept is an uninteresting decision that can be
 * changed later without touching anything that matters.
 */

const DIR = process.env["PLUMB_STORE"] ?? "out/reports";

export type StoredReport = SavedSpec<ReportDoc>;

const VALID_ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;

export function isValidId(id: string): boolean {
  return VALID_ID.test(id);
}

/**
 * A name a person would type, turned into something safe to put in a path.
 *
 * People name a report "2016 product performance", not "2016-product-
 * performance" — asking them to invent an identifier is asking them to do the
 * computer's job, and getting it wrong should not be an error they have to
 * understand.
 *
 * Returns an empty string when nothing usable survives, which the caller has to
 * handle rather than paper over.
 */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

function pathFor(id: string): string {
  // Ids reach here from a URL as well as from a form, so they are constrained
  // rather than trusted. This stays strict; callers make it friendly.
  if (!isValidId(id)) throw new Error(`Bad report id: ${id}`);
  return join(DIR, `${id}.json`);
}

export function saveReport(id: string, report: StoredReport): string {
  mkdirSync(DIR, { recursive: true });
  const path = pathFor(id);
  writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  return path;
}

export function reportExists(id: string): boolean {
  return isValidId(id) && existsSync(pathFor(id));
}

/**
 * An id that could never be written cannot name a stored report, so an invalid
 * one is simply absent — the same refusal as before, without a stack trace where
 * a "not found" belongs.
 */
export function loadReport(id: string): StoredReport | null {
  if (!isValidId(id)) return null;
  const path = pathFor(id);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as StoredReport;
}

export function listReports(): Array<{ id: string; title: string; savedAt: string; fullyBound: boolean }> {
  if (!existsSync(DIR)) return [];
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const id = f.replace(/\.json$/, "");
      const r = loadReport(id)!;
      return { id, title: r.spec.title, savedAt: r.savedAt, fullyBound: r.fullyBound };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}
