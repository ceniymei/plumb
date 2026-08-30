import type { Catalog, CatalogDimension } from "@ceniy/plumb-spec";
import {
  catalogFromInfoDax,
  catalogFromTmdl,
  enrichFromTmdl,
  noteMissingFormats,
  relationshipsFromInfoDax,
} from "../normalize.js";
import { executeQuery } from "../rest.js";
import { daxColumn } from "../dax/escape.js";
import { probeInfoDax } from "./info-dax.js";
import { fetchTmdlDefinition } from "./fabric-tmdl.js";

export interface StrategyAttempt {
  name: string;
  permissionNeeded: string;
  outcome: "worked" | "failed" | "skipped";
  detail: string;
}

export interface MetadataOutcome {
  catalog: Catalog | null;
  attempts: StrategyAttempt[];
}

/**
 * Checklist 2.1 — try in order until one works, and keep the record of what each
 * one did. The record is the deliverable here, not just the catalog: which path
 * worked and what permission it needed is an open item the review asks for.
 */
export async function retrieveCatalog(args: {
  datasetToken: string;
  /** Fabric getDefinition needs its own scope, and often a more privileged account. */
  fabricToken?: string;
  modelId: string;
  modelName: string;
  retrievedAs: Catalog["retrievedAs"];
}): Promise<MetadataOutcome> {
  const attempts: StrategyAttempt[] = [];

  // Strategy A — INFO functions through executeQueries. Same token, same scope
  // as the data path. If this works, Phase 2 costs nothing.
  const info = await probeInfoDax(args.datasetToken);
  if (info.works) {
    attempts.push({
      name: `info-dax (${info.variant})`,
      permissionNeeded: "Dataset.Read.All + Build — same as the data queries",
      outcome: "worked",
      detail: `${info.measures.length} measure rows, ${info.columns.length} column rows, ${info.relationships.length} relationships`,
    });
    let catalog = catalogFromInfoDax(info.measures, info.columns, {
      modelId: args.modelId,
      modelName: args.modelName,
      retrievedAs: args.retrievedAs,
      relationships: relationshipsFromInfoDax(info.relationships),
      relationshipsKnown: true,
    });

    // The DAX path is complete except for format strings. If a Fabric-scoped
    // token is at hand, borrow those from TMDL; otherwise record the gap.
    if (args.fabricToken) {
      const tmdl = await fetchTmdlDefinition(args.fabricToken);
      if (tmdl.works && tmdl.model) {
        catalog = enrichFromTmdl(catalog, tmdl.model);
        attempts.push({
          name: "fabric-tmdl (format strings only)",
          permissionNeeded: "SemanticModel.Read.All",
          outcome: "worked",
          detail: "Merged format strings into the catalog built from INFO.VIEW.*",
        });
      } else {
        catalog = noteMissingFormats(catalog);
        attempts.push({
          name: "fabric-tmdl (format strings only)",
          permissionNeeded: "SemanticModel.Read.All",
          outcome: "failed",
          detail: tmdl.failure ?? "unknown",
        });
      }
    } else {
      catalog = noteMissingFormats(catalog);
    }

    return { catalog, attempts };
  }
  attempts.push({
    name: "info-dax",
    permissionNeeded: "Dataset.Read.All + Build",
    outcome: "failed",
    detail: info.failure ?? "unknown",
  });

  // Strategy B — Fabric item definition as TMDL. Richest metadata, highest
  // permission. If only this works, the architecture changes (see 2.2).
  const token = args.fabricToken ?? args.datasetToken;
  const tmdl = await fetchTmdlDefinition(token);
  if (tmdl.works && tmdl.model) {
    attempts.push({
      name: "fabric-tmdl",
      permissionNeeded: "SemanticModel.Read.All, and workspace rights above Build in practice",
      outcome: "worked",
      detail: `${tmdl.files.length} TMDL parts, ${tmdl.model.measures.length} measures, ${tmdl.model.columns.length} columns`,
    });
    return {
      catalog: catalogFromTmdl(tmdl.model, {
        modelId: args.modelId,
        modelName: args.modelName,
        retrievedAs: args.retrievedAs,
      }),
      attempts,
    };
  }
  attempts.push({
    name: "fabric-tmdl",
    permissionNeeded: "SemanticModel.Read.All",
    outcome: "failed",
    detail: tmdl.failure ?? "unknown",
  });

  // Strategy C — XMLA. Not implementable as plain HTTP from Node: the endpoint
  // speaks the Analysis Services SOAP protocol and the practical clients are
  // ADOMD.NET / TOM or the Tabular Editor CLI. Recorded rather than attempted so
  // the write-up says something true.
  attempts.push({
    name: "xmla-discover",
    permissionNeeded: "Build + a capacity with the XMLA read endpoint enabled",
    outcome: "skipped",
    detail:
      "No usable pure-JS XMLA client. If A and B both fail, run Tabular Editor CLI or a small .NET/TOM helper once as a service identity, emit the catalog JSON, and load it with --catalog. See README.",
  });

  return { catalog: null, attempts };
}

/**
 * Sample values make the difference between the model guessing "Bikes" and
 * knowing the column actually contains "Mountain Bikes". They also decide
 * whether a filter on an unseen value is a hard validation failure or merely an
 * empty result, so the *completeness* of each list is recorded, not just the
 * values.
 */
export async function enrichSampleValues(
  accessToken: string,
  catalog: Catalog,
  opts: { maxDimensions?: number; perDimension?: number; concurrency?: number } = {},
): Promise<{ catalog: Catalog; failures: string[] }> {
  const maxDimensions = opts.maxDimensions ?? 60;
  const perDimension = opts.perDimension ?? 50;
  const concurrency = opts.concurrency ?? 4;
  const failures: string[] = [];

  const targets = catalog.dimensions.filter((d) => d.dataType === "string").slice(0, maxDimensions);
  const enriched = new Map<string, { values: string[]; complete: boolean }>();

  async function fetchOne(dim: CatalogDimension): Promise<void> {
    const col = daxColumn(dim.table, dim.column);
    // One more than we want to keep: if the extra row never arrives, the list we
    // have is the column's entire domain.
    const dax = `EVALUATE TOPN(${perDimension + 1}, VALUES(${col}), ${col}, ASC)`;
    try {
      const result = await executeQuery(accessToken, dax);
      enriched.set(dim.id, summariseSampleValues(result.rows, perDimension));
    } catch (err) {
      failures.push(`${dim.id}: ${String(err)}`);
    }
  }

  for (let i = 0; i < targets.length; i += concurrency) {
    await Promise.all(targets.slice(i, i + concurrency).map(fetchOne));
  }

  const dimensions: CatalogDimension[] = catalog.dimensions.map((d) => {
    const found = enriched.get(d.id);
    return found ? { ...d, sampleValues: found.values, sampleValuesComplete: found.complete } : d;
  });

  return { catalog: { ...catalog, dimensions }, failures };
}

export interface SampleSummary {
  values: string[];
  complete: boolean;
}

/**
 * Completeness is decided by how many rows the source returned, not by how many
 * survived filtering.
 *
 * DAX `VALUES()` can include a blank row, so filtering first eats exactly the
 * one extra row that was asked for to detect truncation, and a 20,000-value
 * column reports itself as fully enumerated. Rule 4.4 then rejects every filter
 * on a value outside the first 50 — valid specs, refused, for a reason nobody
 * would find by reading the spec.
 */
export function summariseSampleValues(rows: Array<Record<string, unknown>>, perDimension: number): SampleSummary {
  const complete = rows.length <= perDimension;

  const values = rows
    .map((row) => Object.values(row)[0])
    .filter((v): v is string | number => v !== null && v !== undefined && String(v) !== "")
    .map(String)
    .slice(0, perDimension);

  return { values, complete };
}
