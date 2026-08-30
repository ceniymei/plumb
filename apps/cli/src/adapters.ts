import { resolveDataMode } from "./config.js";
import { FixtureAdapter } from "@ceniy/plumb-spec/fixture";
import { acquireToken, config as pbi, LiveAdapter } from "@ceniy/plumb-powerbi";
import type { DataAdapter } from "@ceniy/plumb-spec";

export interface AdapterOptions {
  /** Fixture identity key ("a", "b", "c"). Ignored in live mode. */
  identity?: string;
}

/**
 * Picks the data source. This is the only place in the application that knows
 * both adapters exist; everything downstream sees only the interface.
 */
export async function createAdapter(opts: AdapterOptions = {}): Promise<DataAdapter> {
  if (resolveDataMode() === "fixture") {
    return new FixtureAdapter(opts.identity ?? "b");
  }
  const token = await acquireToken(pbi.powerbi.scopes.dataset);
  return new LiveAdapter(token.accessToken, token.account);
}
