import { config } from "./config.js";
import { expiredAt } from "./auth/claims.js";

export interface DaxRow {
  [column: string]: string | number | boolean | null;
}

export interface ExecuteQueriesResult {
  rows: DaxRow[];
  /** Bytes of the response body, so Phase 5.3 can reason about the 15 MB cap. */
  responseBytes: number;
  elapsedMs: number;
}

/** Maps a Power BI failure onto the diagnosis table in checklist Phase 1. */
export type PowerBIErrorKind =
  | "unauthorized"
  | "entity_not_found"
  | "license"
  | "feature_disabled"
  | "rate_limited"
  | "dax_error"
  | "unknown";

export class PowerBIError extends Error {
  constructor(
    readonly kind: PowerBIErrorKind,
    message: string,
    readonly status: number,
    readonly body: string,
    readonly likelyCause: string,
    /** Seconds the service asked us to wait, when it said. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = "PowerBIError";
  }
}

/**
 * A rejected call, explained.
 *
 * The token is passed in for one reason: a token that died an hour ago comes
 * back as 401 or 403, indistinguishable from a scope that was never granted.
 * Telling the reader to go check their scopes when the real answer is "sign in
 * again" costs an afternoon, and we can tell the difference locally — the
 * expiry is written on the token we just sent.
 */
function classify(status: number, body: string, accessToken?: string): { kind: PowerBIErrorKind; likelyCause: string } {
  const lower = body.toLowerCase();
  if (status === 401 || status === 403) {
    const dead = accessToken ? expiredAt(accessToken) : null;
    if (dead) {
      return {
        kind: "unauthorized",
        likelyCause: `The access token expired at ${dead.toISOString()}, so this was rejected before permissions were ever considered. Sign in again.`,
      };
    }
    if (lower.includes("license") || lower.includes("powerbifreeuser")) {
      return { kind: "license", likelyCause: "Account's license is insufficient for this capacity. Record this — it is a real finding, not a bug." };
    }
    if (lower.includes("disabled") || lower.includes("tenant") || lower.includes("notsupported")) {
      return {
        kind: "feature_disabled",
        likelyCause:
          "Tenant setting may be off: Admin portal -> Tenant settings -> Integration settings -> " +
          "'Dataset Execute Queries REST API' (renamed 'Semantic Model Execute Queries REST API' in newer tenants).",
      };
    }
    return { kind: "unauthorized", likelyCause: "Token scope missing (need Dataset.Read.All in scp), or admin consent not granted." };
  }
  if (lower.includes("entity cannot be found") || lower.includes("itemnotfound") || status === 404) {
    return { kind: "entity_not_found", likelyCause: "Missing Build permission on the semantic model, or wrong workspace/dataset id." };
  }
  if (status === 429) return { kind: "rate_limited", likelyCause: "Too many executeQueries calls. Back off and retry." };
  if (lower.includes("dax") || lower.includes("query") || status === 400) {
    return { kind: "dax_error", likelyCause: "The generated DAX was rejected. This is our bug, not a permissions problem." };
  }
  return { kind: "unknown", likelyCause: "Unrecognised failure. Read the raw body below." };
}

/**
 * POST /v1.0/myorg/groups/{groupId}/datasets/{datasetId}/executeQueries
 *
 * One query per call, one table per query — that is an API constraint, and it is
 * why the spec compiles to exactly one DAX statement per chart.
 */
/**
 * Runs a query, waiting out throttling rather than failing on it.
 *
 * A page that re-queries on every view will meet 429 sooner or later; it is a
 * normal operating condition for this design, not an error to surface. Anything
 * else — a bad token, a missing model, wrong DAX — is thrown immediately,
 * because retrying those only wastes the reader's time.
 */
export async function executeQuery(
  accessToken: string,
  dax: string,
  opts: { workspaceId?: string; datasetId?: string; attempts?: number } = {},
): Promise<ExecuteQueriesResult> {
  const attempts = opts.attempts ?? 3;

  for (let attempt = 1; ; attempt++) {
    try {
      return await executeQueryOnce(accessToken, dax, opts);
    } catch (err) {
      const throttled = err instanceof PowerBIError && err.kind === "rate_limited";
      if (!throttled || attempt >= attempts) throw err;

      const wait = ((err as PowerBIError).retryAfter ?? Math.min(2 ** attempt, 8)) * 1000;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

async function executeQueryOnce(
  accessToken: string,
  dax: string,
  opts: { workspaceId?: string; datasetId?: string } = {},
): Promise<ExecuteQueriesResult> {
  const workspaceId = opts.workspaceId ?? config.powerbi.workspaceId;
  const datasetId = opts.datasetId ?? config.powerbi.datasetId;
  const url = `${config.powerbi.apiBase}/groups/${workspaceId}/datasets/${datasetId}/executeQueries`;

  const started = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      queries: [{ query: dax }],
      serializerSettings: { includeNulls: true },
    }),
  });

  const text = await res.text();
  const elapsedMs = Date.now() - started;

  if (!res.ok) {
    const { kind, likelyCause } = classify(res.status, text, accessToken);
    const retryAfter = Number(res.headers.get("Retry-After") ?? "") || null;
    throw new PowerBIError(kind, `executeQueries failed with ${res.status}`, res.status, text, likelyCause, retryAfter);
  }

  const parsed = JSON.parse(text) as {
    results?: Array<{ tables?: Array<{ rows?: DaxRow[] }>; error?: unknown }>;
  };

  const first = parsed.results?.[0];
  if (first?.error) {
    throw new PowerBIError("dax_error", "Query returned an error", 200, JSON.stringify(first.error), "The generated DAX was rejected by the model.");
  }

  return {
    rows: first?.tables?.[0]?.rows ?? [],
    responseBytes: Buffer.byteLength(text, "utf8"),
    elapsedMs,
  };
}

export async function getDataset(accessToken: string, workspaceId: string, datasetId: string): Promise<unknown> {
  const res = await fetch(`${config.powerbi.apiBase}/groups/${workspaceId}/datasets/${datasetId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) {
    const { kind, likelyCause } = classify(res.status, text, accessToken);
    throw new PowerBIError(kind, `GET dataset failed with ${res.status}`, res.status, text, likelyCause);
  }
  return JSON.parse(text);
}

export interface ModelFreshness {
  /** When the model last finished loading data, not when this page was drawn. */
  lastRefreshed: string | null;
  status: string | null;
  /** Direct Lake reframes without a refresh entry, so absence is not an error. */
  known: boolean;
}

/**
 * When the model last took in data.
 *
 * A page that queries live still shows whatever the model last loaded. Printing
 * the render time next to the numbers invites the reader to believe the data is
 * that fresh, which is a promise nothing here makes. This is the number that is
 * actually true.
 */
export async function getFreshness(
  accessToken: string,
  workspaceId = config.powerbi.workspaceId,
  datasetId = config.powerbi.datasetId,
): Promise<ModelFreshness> {
  const url = `${config.powerbi.apiBase}/groups/${workspaceId}/datasets/${datasetId}/refreshes?$top=1`;
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) return { lastRefreshed: null, status: null, known: false };

    const body = (await res.json()) as { value?: Array<{ endTime?: string; startTime?: string; status?: string }> };
    const latest = body.value?.[0];
    if (!latest) return { lastRefreshed: null, status: null, known: false };

    return {
      lastRefreshed: latest.endTime ?? latest.startTime ?? null,
      status: latest.status ?? null,
      known: true,
    };
  } catch {
    return { lastRefreshed: null, status: null, known: false };
  }
}
