import type { QueryPlan, PlanFilter } from "../plan.js";
import type { DataAdapter, ResultRow, ResultSet, Cell } from "../adapter.js";
import {
  DIMENSION_FIELDS,
  FIXTURE_IDENTITIES,
  FIXTURE_ROLES,
  MEASURE_DEFINITIONS,
  generateFacts,
  type FactRow,
  type FixtureIdentity,
} from "./model.js";

/**
 * Answers the same query plan as the live adapter, over local rows, with RLS
 * simulated the way the semantic model would apply it: the role predicate runs
 * first, before any filter or aggregation the user asked for. That ordering is
 * the whole point — it is why Account A and Account B see different numbers for
 * an identical spec.
 */
export class FixtureAdapter implements DataAdapter {
  readonly mode = "fixture" as const;
  readonly identity: string;
  private readonly facts: FactRow[];
  private readonly who: FixtureIdentity;

  constructor(identityKey: keyof typeof FIXTURE_IDENTITIES | string = "b") {
    const who = FIXTURE_IDENTITIES[identityKey as keyof typeof FIXTURE_IDENTITIES];
    if (!who) {
      throw new Error(`Unknown fixture identity "${identityKey}". Use one of: ${Object.keys(FIXTURE_IDENTITIES).join(", ")}`);
    }
    this.who = who;
    this.identity = who.username;

    const all = generateFacts();
    const role = who.role ? FIXTURE_ROLES[who.role] : undefined;
    this.facts = role ? all.filter(role.filter) : all;
  }

  get roleName(): string | null {
    return this.who.role;
  }

  get label(): string {
    return this.who.label;
  }

  async run(plan: QueryPlan): Promise<ResultSet> {
    // The fixture has no query language, so it reports the plan itself. That is
    // still the honest answer to "what was asked", which is all the field is for.
    const query = JSON.stringify(plan, null, 2);
    const started = Date.now();

    const filtered = this.facts.filter((row) => plan.filters.every((f) => matches(row, f)));

    let rows: ResultRow[];

    if (plan.groupBy.length === 0) {
      rows = [evaluateMeasures(plan, filtered, this.facts, {})];
    } else {
      const groups = new Map<string, { key: Record<string, Cell>; rows: FactRow[] }>();
      for (const row of filtered) {
        const key: Record<string, Cell> = {};
        for (const g of plan.groupBy) key[g.id] = fieldValue(row, g.id);
        const hash = JSON.stringify(plan.groupBy.map((g) => key[g.id]));
        const existing = groups.get(hash);
        if (existing) existing.rows.push(row);
        else groups.set(hash, { key, rows: [row] });
      }
      rows = [...groups.values()].map((g) => evaluateMeasures(plan, g.rows, this.facts, g.key));
    }

    if (plan.sort) {
      const { by, direction } = plan.sort;
      rows.sort((a, b) => compare(a[by] ?? null, b[by] ?? null) * (direction === "asc" ? 1 : -1));
    }

    // Same contract as the live adapter: fetch limit + 1, report truncation.
    const truncated = rows.length > plan.limit;

    return {
      rows: rows.slice(0, plan.limit),
      truncated,
      elapsedMs: Date.now() - started,
      bytes: Buffer.byteLength(JSON.stringify(rows), "utf8"),
      identity: this.identity,
      rlsRole: this.who.role,
      query,
    };
  }
}

function fieldValue(row: FactRow, dimensionId: string): Cell {
  const field = DIMENSION_FIELDS[dimensionId];
  if (!field) throw new Error(`Fixture model has no column for dimension ${dimensionId}.`);
  return row[field] as Cell;
}

function matches(row: FactRow, filter: PlanFilter): boolean {
  const actual = fieldValue(row, filter.field.id);
  switch (filter.op) {
    case "eq":
    case "in":
      return filter.values.some((v) => looseEquals(actual, v));
    case "gte":
      return filter.values[0] !== undefined && compare(actual, filter.values[0] as Cell) >= 0;
    case "lte":
      return filter.values[0] !== undefined && compare(actual, filter.values[0] as Cell) <= 0;
  }
}

function looseEquals(a: Cell, b: Cell): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return String(a).toLowerCase() === String(b).toLowerCase();
}

function compare(a: Cell, b: Cell): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const [x, y] = [String(a), String(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

function evaluateMeasures(
  plan: QueryPlan,
  groupRows: FactRow[],
  allRlsRows: FactRow[],
  key: Record<string, Cell>,
): ResultRow {
  const out: ResultRow = { ...key };
  for (const m of plan.measures) {
    const def = MEASURE_DEFINITIONS[m.id];
    if (!def) throw new Error(`Fixture model has no measure ${m.id}.`);
    const value = def.evaluate(groupRows, { all: allRlsRows, group: groupRows });
    // Enough precision that a ratio survives rounding.
    out[m.id] = value === null ? null : Math.round(value * 1e6) / 1e6;
  }
  return out;
}
