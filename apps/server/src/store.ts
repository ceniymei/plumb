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

function pathFor(id: string): string {
  // Ids come in from the URL, so they are constrained rather than trusted.
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/i.test(id)) throw new Error(`Bad report id: ${id}`);
  return join(DIR, `${id}.json`);
}

export function saveReport(id: string, report: StoredReport): string {
  mkdirSync(DIR, { recursive: true });
  const path = pathFor(id);
  writeFileSync(path, JSON.stringify(report, null, 2), "utf8");
  return path;
}

export function loadReport(id: string): StoredReport | null {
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
