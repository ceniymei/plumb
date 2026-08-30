import "dotenv/config";
import { createServer } from "node:http";
import { acquireToken, acquireTokenSilent, config as pbi, getFreshness, LiveAdapter } from "@ceniy/plumb-powerbi";
import { loadCatalog } from "@ceniy/plumb-spec";
import { FixtureAdapter, buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import type { Catalog, DataAdapter } from "@ceniy/plumb-spec";
import { handle, type Deps } from "./handler.js";

/**
 * Serves saved reports, re-querying on every request.
 *
 * One identity for now: the token belongs to whoever signed the process in.
 * Serving several people means exchanging each viewer's session for a delegated
 * token, and that is a separate piece of work — not a detail to bolt on here,
 * because the whole security story rests on which token ran the query.
 */

const PORT = Number(process.env["PORT"] ?? 4000);
const live = (process.env["DATA_MODE"] ?? "fixture") === "live";

async function build(): Promise<Deps> {
  if (!live) {
    console.log("  fixture mode - no credentials, no network, invented numbers");
    return {
      catalog: buildFixtureCatalog(),
      adapter: new FixtureAdapter("b"),
      freshness: async () => ({ lastRefreshed: null, status: null, known: false }),
    };
  }

  // Signing in may need a person, so it happens once, here, before the port
  // opens. Everything after that must not: a request is not allowed to block on
  // a device code nobody is watching for.
  const token = await acquireToken(pbi.powerbi.scopes.dataset);

  const accessToken = async (): Promise<string> => {
    const current = await acquireTokenSilent(pbi.powerbi.scopes.dataset);
    if (!current) {
      throw new Error(
        "The sign-in has expired and cannot be renewed without someone present. Restart the server and sign in again.",
      );
    }
    return current.accessToken;
  };

  const catalog: Catalog = loadCatalog();
  const adapter: DataAdapter = new LiveAdapter(accessToken, token.account);

  console.log(`  live - queried as ${token.account}`);
  console.log(`  model ${catalog.modelName}, ${catalog.measures.length} measures`);

  return { catalog, adapter, freshness: async () => getFreshness(await accessToken()) };
}

/** Form posts only — there is no API surface here, and nothing accepts JSON. */
async function readBody(req: import("node:http").IncomingMessage): Promise<URLSearchParams | undefined> {
  if (req.method !== "POST") return undefined;

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64_000) throw new Error("Request body too large");
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

const deps = await build();

createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  readBody(req)
    .then((body) => handle(url, deps, body))
    .then((reply) => {
      res.writeHead(reply.status, {
        ...reply.headers,
        "Content-Type": reply.contentType,
        // Every result is specific to the viewer, because row-level security
        // makes it so. Nothing in front of this may cache it.
        "Cache-Control": "no-store, private",
      });
      res.end(reply.body);
    })
    .catch((err) => {
      console.error(err);
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal error");
    });
}).listen(PORT, () => {
  console.log(`\n  http://localhost:${PORT}\n`);
});
