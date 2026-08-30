import "dotenv/config";

/**
 * Power BI connection settings, read from the environment.
 *
 * They live in this package rather than in the application because they belong
 * to this adapter: an app using a different data source should not have to know
 * these variable names exist.
 */

function opt(name: string): string | undefined {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : undefined;
}

function req(name: string): string {
  const v = opt(name);
  if (!v) throw new Error(`Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`);
  return v;
}

export const config = {
  powerbi: {
    get tenantId() { return req("PBI_TENANT_ID"); },
    get clientId() { return req("PBI_CLIENT_ID"); },
    get workspaceId() { return req("PBI_WORKSPACE_ID"); },
    get datasetId() { return req("PBI_DATASET_ID"); },
    /** Workspace *name* is what the XMLA endpoint addresses, not the guid. */
    get workspaceName() { return opt("PBI_WORKSPACE_NAME"); },
    apiBase: "https://api.powerbi.com/v1.0/myorg",
    fabricApiBase: "https://api.fabric.microsoft.com/v1",
    scopes: {
      /** Enough for executeQueries. Deliberately no write scope anywhere. */
      dataset: ["https://analysis.windows.net/powerbi/api/Dataset.Read.All"],
      /**
       * Listing workspaces is a different scope from reading a dataset, and the
       * core pipeline never needs it — only the id-discovery helper does.
       */
      workspace: [
        "https://analysis.windows.net/powerbi/api/Dataset.Read.All",
        "https://analysis.windows.net/powerbi/api/Workspace.Read.All",
      ],
      /** Refreshing (reframing) a model is a write, and needs a write scope. */
      datasetWrite: [
        "https://analysis.windows.net/powerbi/api/Dataset.ReadWrite.All",
      ],
      /** Fabric getDefinition needs its own, more elevated, scope. */
      fabricItem: ["https://api.fabric.microsoft.com/SemanticModel.Read.All"],
      /**
       * Editing the model. Deliberately separate: nothing in the query pipeline
       * ever asks for this, so a write scope is only ever present when someone
       * ran the model command on purpose.
       */
      get fabricItemWrite(): string[] {
        const override = opt("FABRIC_WRITE_SCOPES");
        return override
          ? override.split(",").map((s) => s.trim())
          : ["https://api.fabric.microsoft.com/SemanticModel.ReadWrite.All"];
      },
    },
    /** Where the MSAL token cache lives so repeated CLI runs do not re-prompt. */
    get tokenCachePath() { return opt("PBI_TOKEN_CACHE") ?? ".token-cache.json"; },
    /**
     * A ready-made bearer token, bypassing the app registration entirely.
     * Useful when you cannot register an app or grant consent yet — the token
     * still belongs to a signed-in user, so RLS applies exactly as before.
     */
    get accessToken() { return opt("PBI_ACCESS_TOKEN"); },
  },

  limits: {
    /** Power BI executeQueries caps. */
    apiMaxRows: 100_000,
    apiMaxValues: 1_000_000,
    apiMaxBytes: 15 * 1024 * 1024,
    /** Our own default cap per chart, so truncation is noticed long before the API's. */
    defaultRowLimit: 1_000,
  },
} as const;

export function havePowerBI(): boolean {
  const target = Boolean(opt("PBI_WORKSPACE_ID") && opt("PBI_DATASET_ID"));
  const auth = Boolean(opt("PBI_ACCESS_TOKEN")) || Boolean(opt("PBI_TENANT_ID") && opt("PBI_CLIENT_ID"));
  return target && auth;
}
