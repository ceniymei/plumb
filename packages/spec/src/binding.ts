import type { Catalog } from "./types/catalog.js";
import { findDimension, findMeasure } from "./types/catalog.js";
import type { ReportSpec } from "./types/spec.js";
import type { ReportDoc } from "./types/report.js";

/**
 * Making a saved spec survive the model it was written against.
 *
 * A spec references measures and dimensions by name, because a name is what a
 * person reads and what a language model can be asked to produce. A name is also
 * exactly the thing that moves: the data team renames "Total Sales" to "Net
 * Sales" and every saved report silently breaks — or worse, quietly binds to a
 * *different* measure that has since taken the old name.
 *
 * So a spec is saved together with the stable ids of everything it references.
 * Reopening resolves by stable id first and rewrites the names to match the
 * model as it is now. Names are for reading; stable ids are for meaning.
 */

export type RefKind = "measure" | "dimension";

export interface SpecBinding {
  /** The id as written in the spec at save time. */
  id: string;
  kind: RefKind;
  /** null when the source could not supply one — see `SavedSpec.fullyBound`. */
  stableId: string | null;
}

export interface SavedSpec<T extends ReportSpec | ReportDoc> {
  savedVersion: "1";
  modelId: string;
  savedAt: string;
  spec: T;
  bindings: SpecBinding[];
  /**
   * False when any reference had no stable id, in which case reopening can only
   * match by name. Recorded rather than hidden: a save that cannot promise
   * durability should say so at save time, not fail mysteriously months later.
   */
  fullyBound: boolean;
}

export interface Rename {
  from: string;
  to: string;
  kind: RefKind;
}

export interface WeakMatch {
  id: string;
  kind: RefKind;
  reason: "no-stable-id-saved" | "stable-id-gone-name-matched";
}

export interface BrokenRef {
  id: string;
  kind: RefKind;
  stableId: string | null;
}

export interface RebindResult<T extends ReportSpec | ReportDoc> {
  spec: T;
  renames: Rename[];
  /** Resolved, but by name rather than by identity. Trustworthy only if nobody reused a name. */
  weak: WeakMatch[];
  /** Not in the model any more. The spec must not run. */
  broken: BrokenRef[];
}

// ---------------------------------------------------------------------------
// Walking the references in a spec
// ---------------------------------------------------------------------------

/**
 * Every position in a spec that names a catalog entry, visited in one place so
 * that adding a field to the spec cannot silently escape rebinding.
 */
function mapRefs<T extends ReportSpec | ReportDoc>(spec: T, fn: (id: string, kind: RefKind) => string): T {
  // A union narrowed by `in`, not an intersection: the two versions disagree on
  // specVersion, so an intersection of them is uninhabitable.
  const clone: ReportSpec | ReportDoc = JSON.parse(JSON.stringify(spec));

  const measures = (list: string[]) => list.map((m) => fn(m, "measure"));
  const dims = (list: string[]) => list.map((d) => fn(d, "dimension"));
  const filters = <F extends { field: string }>(list: F[]) =>
    list.map((f) => ({ ...f, field: fn(f.field, "dimension") }));

  /** `sort.by` is whichever kind it turns out to be within its own scope. */
  const sortBy = <S extends { by: string }>(sort: S | null | undefined, scopeMeasures: string[]) =>
    sort ? { ...sort, by: fn(sort.by, scopeMeasures.includes(sort.by) ? "measure" : "dimension") } : sort;

  if ("blocks" in clone) {
    clone.filters = filters(clone.filters);
    if (clone.parameter) clone.parameter = { ...clone.parameter, field: fn(clone.parameter.field, "dimension") };
    clone.blocks = clone.blocks.map((block) => {
      const scope = block.measures;
      const base = { ...block, measures: measures(block.measures), filters: filters(block.filters) };
      if (base.type === "kpi") return base;
      return { ...base, groupBy: dims(base.groupBy), sort: sortBy(base.sort, scope) };
    });
    return clone as T;
  }

  const scope = clone.measures;
  clone.measures = measures(clone.measures);
  clone.groupBy = dims(clone.groupBy);
  clone.filters = filters(clone.filters);
  clone.sort = sortBy(clone.sort, scope) ?? null;
  return clone as T;
}

function collectRefs<T extends ReportSpec | ReportDoc>(spec: T): Array<{ id: string; kind: RefKind }> {
  const found: Array<{ id: string; kind: RefKind }> = [];
  mapRefs(spec, (id, kind) => {
    if (!found.some((f) => f.id === id && f.kind === kind)) found.push({ id, kind });
    return id;
  });
  return found;
}

// ---------------------------------------------------------------------------

function stableIdOf(catalog: Catalog, id: string, kind: RefKind): string | null {
  return (kind === "measure" ? findMeasure(catalog, id) : findDimension(catalog, id))?.stableId ?? null;
}

export function bindSpec<T extends ReportSpec | ReportDoc>(
  spec: T,
  catalog: Catalog,
  savedAt: string,
): SavedSpec<T> {
  const bindings = collectRefs(spec).map(({ id, kind }) => ({
    id,
    kind,
    stableId: stableIdOf(catalog, id, kind),
  }));

  return {
    savedVersion: "1",
    modelId: catalog.modelId,
    savedAt,
    spec,
    bindings,
    fullyBound: bindings.every((b) => b.stableId !== null),
  };
}

/**
 * Resolves a saved spec against the model as it is now.
 *
 * Stable id wins over name, always. If the model has renamed something, the
 * returned spec uses the new name and the change is reported. If a stable id has
 * disappeared but a name still matches, that is recorded as a *weak* match — the
 * object may have been deleted and recreated, in which case the name is a
 * coincidence rather than a link, and only a person can tell.
 */
export function rebind<T extends ReportSpec | ReportDoc>(saved: SavedSpec<T>, catalog: Catalog): RebindResult<T> {
  const bindings = new Map(saved.bindings.map((b) => [`${b.kind}:${b.id}`, b]));
  const renames: Rename[] = [];
  const weak: WeakMatch[] = [];
  const broken: BrokenRef[] = [];

  const byStableId = (kind: RefKind, stableId: string): string | null => {
    const pool = kind === "measure" ? catalog.measures : catalog.dimensions;
    return pool.find((e) => e.stableId !== null && e.stableId === stableId)?.id ?? null;
  };

  const existsByName = (kind: RefKind, id: string): boolean =>
    Boolean(kind === "measure" ? findMeasure(catalog, id) : findDimension(catalog, id));

  const spec = mapRefs(saved.spec, (id, kind) => {
    const binding = bindings.get(`${kind}:${id}`);

    if (binding?.stableId) {
      const current = byStableId(kind, binding.stableId);
      if (current) {
        if (current !== id) renames.push({ from: id, to: current, kind });
        return current;
      }
      if (existsByName(kind, id)) {
        weak.push({ id, kind, reason: "stable-id-gone-name-matched" });
        return id;
      }
      broken.push({ id, kind, stableId: binding.stableId });
      return id;
    }

    // Saved without a stable id: a name match is all there is.
    if (existsByName(kind, id)) {
      weak.push({ id, kind, reason: "no-stable-id-saved" });
      return id;
    }
    broken.push({ id, kind, stableId: null });
    return id;
  });

  const dedupe = <V extends { id: string; kind: RefKind }>(list: V[]): V[] =>
    list.filter((v, i) => list.findIndex((o) => o.id === v.id && o.kind === v.kind) === i);

  return {
    spec,
    renames: renames.filter((r, i) => renames.findIndex((o) => o.from === r.from && o.kind === r.kind) === i),
    weak: dedupe(weak),
    broken: dedupe(broken),
  };
}

/** One line per problem, for a log or an error page. */
export function describeRebind(result: RebindResult<ReportSpec | ReportDoc>): string[] {
  return [
    ...result.renames.map((r) => `renamed in the model: ${r.kind} "${r.from}" is now "${r.to}"`),
    ...result.weak.map((w) =>
      w.reason === "no-stable-id-saved"
        ? `${w.kind} "${w.id}" was saved without a stable id and could only be matched by name`
        : `${w.kind} "${w.id}" no longer has its saved identity; a name matched, which may be a different object`,
    ),
    ...result.broken.map((b) => `${b.kind} "${b.id}" is no longer in the model`),
  ];
}
