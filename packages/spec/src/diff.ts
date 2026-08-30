import type { Catalog } from "./types/catalog.js";
import { findDimension } from "./types/catalog.js";
import type { Filter, ReportSpec } from "./types/spec.js";
import type { Block, ReportDoc } from "./types/report.js";

/**
 * What changed between two specifications.
 *
 * A conversation needs to tell the reader what it just did, and the honest way
 * to produce that is to compare the two specs — not to ask the model to describe
 * its own work. A model narrating its changes can be confidently wrong about
 * them in exactly the way a chart title can; a diff cannot.
 *
 * It is also what makes an assumption correctable. "Grouped by month" is only
 * useful to a reader who did not ask for months, and that is precisely the case
 * where the model guessed.
 */

export interface SpecChange {
  /** Where it happened: a block title, or the page itself. */
  where: string;
  text: string;
}

function label(catalog: Catalog, id: string): string {
  return findDimension(catalog, id)?.name ?? id;
}

function describeFilter(catalog: Catalog, f: Filter): string {
  const values = Array.isArray(f.value) ? f.value.join(", ") : String(f.value);
  const op = f.op === "gte" ? "from" : f.op === "lte" ? "up to" : "=";
  return `${label(catalog, f.field)} ${op} ${values}`;
}

function listChange(
  catalog: Catalog,
  what: string,
  before: string[],
  after: string[],
  asDimension = false,
): string[] {
  const name = (id: string) => (asDimension ? label(catalog, id) : id);
  const added = after.filter((x) => !before.includes(x));
  const removed = before.filter((x) => !after.includes(x));
  const out: string[] = [];

  // A one-for-one swap reads as a replacement, which is what it is.
  if (added.length === 1 && removed.length === 1) {
    return [`${what}: ${name(removed[0]!)} → ${name(added[0]!)}`];
  }
  if (added.length) out.push(`added ${what}: ${added.map(name).join(", ")}`);
  if (removed.length) out.push(`removed ${what}: ${removed.map(name).join(", ")}`);
  return out;
}

function filterChanges(catalog: Catalog, before: Filter[], after: Filter[]): string[] {
  const key = (f: Filter) => `${f.field}|${f.op}|${JSON.stringify(f.value)}`;
  const beforeKeys = before.map(key);
  const afterKeys = after.map(key);

  const added = after.filter((f) => !beforeKeys.includes(key(f)));
  const removed = before.filter((f) => !afterKeys.includes(key(f)));

  // A filter on the same field with a different value is a change, not a pair.
  const changed = added.filter((a) => removed.some((r) => r.field === a.field));
  const trulyAdded = added.filter((a) => !changed.includes(a));
  const trulyRemoved = removed.filter((r) => !changed.some((c) => c.field === r.field));

  return [
    ...changed.map((f) => `filter: ${describeFilter(catalog, f)}`),
    ...trulyAdded.map((f) => `added filter: ${describeFilter(catalog, f)}`),
    ...trulyRemoved.map((f) => `removed filter: ${describeFilter(catalog, f)}`),
  ];
}

function blockGroupBy(block: Block): string[] {
  return block.type === "kpi" ? [] : block.groupBy;
}

function blockChanges(catalog: Catalog, before: Block, after: Block): string[] {
  const out = [
    ...listChange(catalog, "measure", before.measures, after.measures),
    ...listChange(catalog, "grouping", blockGroupBy(before), blockGroupBy(after), true),
    ...filterChanges(catalog, before.filters, after.filters),
  ];

  if (before.type !== after.type) out.push(`type: ${before.type} → ${after.type}`);
  else if (before.type === "chart" && after.type === "chart" && before.chart !== after.chart) {
    out.push(`chart: ${before.chart} → ${after.chart}`);
  }
  if (before.width !== after.width) out.push(`width: ${before.width} → ${after.width}`);
  if (before.title !== after.title) out.push(`title: “${before.title}” → “${after.title}”`);

  return out;
}

/** What a block shows, ignoring how it is dressed. Two blocks with the same one are the same view. */
function signature(block: Block): string {
  return JSON.stringify([block.type, block.measures, blockGroupBy(block)]);
}

/**
 * Pairs the blocks of two reports.
 *
 * Matching by position is wrong the moment a block is removed: everything below
 * shifts up, and a single deletion is reported as a cascade of retitles and
 * resizes. A reader told that four things happened when one did stops believing
 * the list — which costs more than having no list.
 *
 * So: pair on what a block *shows* first, then on its title, and only then fall
 * back to order for whatever is left.
 */
function pairBlocks(before: Block[], after: Block[]): Array<[Block | null, Block | null]> {
  const remainingBefore = [...before];
  const remainingAfter = [...after];
  const pairs: Array<[Block | null, Block | null]> = [];

  const take = (match: (a: Block, b: Block) => boolean) => {
    for (const now of [...remainingAfter]) {
      const old = remainingBefore.find((b) => match(b, now));
      if (!old) continue;
      pairs.push([old, now]);
      remainingBefore.splice(remainingBefore.indexOf(old), 1);
      remainingAfter.splice(remainingAfter.indexOf(now), 1);
    }
  };

  take((a, b) => signature(a) === signature(b));
  take((a, b) => a.title === b.title);

  // Whatever is left is paired in order: an edit that changed both what a block
  // shows and what it is called still reads better as one change than as two.
  while (remainingBefore.length && remainingAfter.length) {
    pairs.push([remainingBefore.shift()!, remainingAfter.shift()!]);
  }
  for (const now of remainingAfter) pairs.push([null, now]);
  for (const old of remainingBefore) pairs.push([old, null]);

  return pairs;
}

export function diffReports(before: ReportDoc, after: ReportDoc, catalog: Catalog): SpecChange[] {
  const changes: SpecChange[] = [];
  const page = (text: string) => changes.push({ where: "the page", text });

  if (before.title !== after.title) page(`title: “${before.title}” → “${after.title}”`);
  for (const text of filterChanges(catalog, before.filters, after.filters)) page(text);

  const beforeParam = before.parameter?.field ?? null;
  const afterParam = after.parameter?.field ?? null;
  if (beforeParam !== afterParam) {
    page(
      afterParam
        ? `the reader now chooses ${label(catalog, afterParam)}`
        : `${label(catalog, beforeParam!)} is no longer chosen by the reader`,
    );
  }

  for (const [old, now] of pairBlocks(before.blocks, after.blocks)) {
    if (old && now) {
      for (const text of blockChanges(catalog, old, now)) changes.push({ where: now.title, text });
    } else if (now) {
      changes.push({ where: now.title, text: "added to the page" });
    } else if (old) {
      changes.push({ where: old.title, text: "removed from the page" });
    }
  }

  return changes;
}

export function diffSpecs(before: ReportSpec, after: ReportSpec, catalog: Catalog): SpecChange[] {
  const changes: SpecChange[] = [
    ...listChange(catalog, "measure", before.measures, after.measures),
    ...listChange(catalog, "grouping", before.groupBy, after.groupBy, true),
    ...filterChanges(catalog, before.filters, after.filters),
  ].map((text) => ({ where: "the chart", text }));

  if (before.chart !== after.chart) changes.push({ where: "the chart", text: `chart: ${before.chart} → ${after.chart}` });
  if ((before.limit ?? null) !== (after.limit ?? null)) {
    changes.push({ where: "the chart", text: `limit: ${before.limit ?? "none"} → ${after.limit ?? "none"}` });
  }
  if (before.sort?.by !== after.sort?.by || before.sort?.direction !== after.sort?.direction) {
    changes.push({
      where: "the chart",
      text: after.sort ? `sorted by ${after.sort.by}, ${after.sort.direction}` : "sorting removed",
    });
  }

  return changes;
}
