import { executeQuery, PowerBIError, type DaxRow } from "../rest.js";

/**
 * Strategy A — ask the model to describe itself, through executeQueries.
 *
 * This is the cheapest possible metadata path: same endpoint, same token, same
 * Dataset.Read.All scope as the data queries. If it works, Phase 2 is solved
 * with no extra permission at all.
 *
 * It may not work. The executeQueries API rejects MDX and DMV queries, and
 * whether DAX INFO functions are allowed through it is exactly the kind of thing
 * that is cheaper to probe than to argue about. So: probe it, record the answer.
 */

export interface InfoDaxProbe {
  works: boolean;
  variant: "info.view" | "info.raw" | null;
  measures: DaxRow[];
  columns: DaxRow[];
  relationships: DaxRow[];
  /** Verbatim failure, so the finding can be written up accurately. */
  failure: string | null;
}

const VARIANTS = [
  {
    name: "info.view" as const,
    measures: "EVALUATE INFO.VIEW.MEASURES()",
    columns: "EVALUATE INFO.VIEW.COLUMNS()",
    relationships: "EVALUATE INFO.VIEW.RELATIONSHIPS()",
  },
  {
    name: "info.raw" as const,
    measures: "EVALUATE INFO.MEASURES()",
    columns: "EVALUATE INFO.COLUMNS()",
    relationships: "EVALUATE INFO.RELATIONSHIPS()",
  },
];

export async function probeInfoDax(accessToken: string): Promise<InfoDaxProbe> {
  let lastFailure = "no attempt made";

  for (const variant of VARIANTS) {
    try {
      const measures = await executeQuery(accessToken, variant.measures);
      const columns = await executeQuery(accessToken, variant.columns);
      // Relationships are queried separately: an empty result is meaningful
      // (the model genuinely has none) and must not look like a failed probe.
      const relationships = await executeQuery(accessToken, variant.relationships);
      return {
        works: true,
        variant: variant.name,
        measures: measures.rows,
        columns: columns.rows,
        relationships: relationships.rows,
        failure: null,
      };
    } catch (err) {
      lastFailure =
        err instanceof PowerBIError
          ? `${variant.name}: ${err.kind} (${err.status}) ${err.body.slice(0, 400)}`
          : `${variant.name}: ${String(err)}`;
    }
  }

  return { works: false, variant: null, measures: [], columns: [], relationships: [], failure: lastFailure };
}
