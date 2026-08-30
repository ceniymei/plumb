import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { PublicClientApplication, type AuthenticationResult, LogLevel } from "@azure/msal-node";
import { config } from "../config.js";

/**
 * Delegated sign-in for the CLI.
 *
 * Every data-access call in this POC runs with the *signed-in user's* token.
 * That is the single most important rule in the checklist: testing with a
 * workspace admin produces a green result that means nothing, because
 * permissions above Build bypass RLS.
 *
 * Device code flow is used because it works for a public client with no redirect
 * URI plumbing, and because it makes "which account am I signing in as" explicit
 * and visible in the terminal.
 *
 * `PBI_ACCESS_TOKEN` short-circuits all of it. That token still belongs to a
 * signed-in user, so nothing about the security model changes — it only removes
 * the app registration from the critical path when you cannot make one yet.
 */

let app: PublicClientApplication | null = null;

function cachePlugin() {
  const path = config.powerbi.tokenCachePath;
  return {
    async beforeCacheAccess(ctx: { tokenCache: { deserialize(s: string): void } }) {
      if (existsSync(path)) ctx.tokenCache.deserialize(readFileSync(path, "utf8"));
    },
    async afterCacheAccess(ctx: { cacheHasChanged: boolean; tokenCache: { serialize(): string } }) {
      if (ctx.cacheHasChanged) {
        writeFileSync(path, ctx.tokenCache.serialize(), { mode: 0o600 });
        chmodSync(path, 0o600);
      }
    },
  };
}

function getApp(): PublicClientApplication {
  if (app) return app;
  app = new PublicClientApplication({
    auth: {
      clientId: config.powerbi.clientId,
      authority: `https://login.microsoftonline.com/${config.powerbi.tenantId}`,
    },
    cache: { cachePlugin: cachePlugin() },
    system: {
      loggerOptions: {
        loggerCallback: () => {},
        piiLoggingEnabled: false,
        logLevel: LogLevel.Error,
      },
    },
  });
  return app;
}

export interface TokenInfo {
  accessToken: string;
  account: string;
  /** Scopes actually granted, from the token response. Checklist 1.1. */
  scopes: string[];
  expiresOn: Date | null;
}

/** Acquires silently when a cached account exists, otherwise prompts device code. */
export async function acquireToken(scopes: readonly string[]): Promise<TokenInfo> {
  const supplied = config.powerbi.accessToken;
  if (supplied) return fromSuppliedToken(supplied);

  const pca = getApp();
  const accounts = await pca.getTokenCache().getAllAccounts();

  let result: AuthenticationResult | null = null;

  if (accounts.length > 0) {
    for (const account of accounts) {
      try {
        result = await pca.acquireTokenSilent({ account, scopes: [...scopes] });
        if (result) break;
      } catch {
        // fall through to interactive
      }
    }
  }

  if (!result) {
    result = await pca.acquireTokenByDeviceCode({
      scopes: [...scopes],
      deviceCodeCallback: (response) => {
        console.log("");
        console.log("  Sign in as the account you are testing with.");
        console.log("  For any test that must respect RLS, that is Account B, not you.");
        console.log("");
        console.log(`  ${response.message}`);
        console.log("");
      },
    });
  }

  if (!result) throw new Error("Failed to acquire a token.");

  return {
    accessToken: result.accessToken,
    account: result.account?.username ?? "unknown",
    scopes: result.scopes ?? [],
    expiresOn: result.expiresOn ?? null,
  };
}

/**
 * Acquires only if it can do so without asking the user anything.
 *
 * Optional enrichment must never sit on a device-code prompt: the user did not
 * ask to sign in again, and a command that silently blocks forever is worse than
 * one that quietly does less.
 */
export async function acquireTokenSilent(scopes: readonly string[]): Promise<TokenInfo | null> {
  const supplied = config.powerbi.accessToken;
  if (supplied) return fromSuppliedToken(supplied);

  const pca = getApp();
  for (const account of await pca.getTokenCache().getAllAccounts()) {
    try {
      const result = await pca.acquireTokenSilent({ account, scopes: [...scopes] });
      if (result) {
        return {
          accessToken: result.accessToken,
          account: result.account?.username ?? "unknown",
          scopes: result.scopes ?? [],
          expiresOn: result.expiresOn ?? null,
        };
      }
    } catch {
      // Not consented, or needs interaction. Either way: not our business here.
    }
  }
  return null;
}

/**
 * A token handed to us rather than acquired. We read its claims so the CLI can
 * still say who it belongs to and when it dies — a paste-expired token otherwise
 * fails as a 401, which reads like a permissions problem.
 */
function fromSuppliedToken(raw: string): TokenInfo {
  // Tokens get pasted out of terminals and JSON blobs, so arrive wrapped in
  // quotes or still carrying their header prefix. Both would be sent verbatim
  // and come back as a 401 that reads like a permissions problem.
  const accessToken = raw
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^Bearer\s+/i, "")
    .trim();

  let claims: Record<string, unknown>;
  try {
    claims = decodeTokenClaims(accessToken);
  } catch {
    throw new Error("PBI_ACCESS_TOKEN is not a JWT. Paste the accessToken value only, without quotes or a 'Bearer ' prefix.");
  }

  const expiresOn = typeof claims["exp"] === "number" ? new Date(claims["exp"] * 1000) : null;
  if (expiresOn && expiresOn.getTime() < Date.now()) {
    throw new Error(`PBI_ACCESS_TOKEN expired at ${expiresOn.toISOString()}. Get a fresh one - these last about an hour.`);
  }

  const audience = String(claims["aud"] ?? "");
  if (audience && !audience.includes("analysis.windows.net/powerbi")) {
    throw new Error(
      `PBI_ACCESS_TOKEN was issued for ${audience}, not the Power BI API.\n` +
        "Request it with --resource https://analysis.windows.net/powerbi/api",
    );
  }

  return {
    accessToken,
    account: String(claims["upn"] ?? claims["unique_name"] ?? claims["preferred_username"] ?? "unknown"),
    scopes: String(claims["scp"] ?? "").split(" ").filter(Boolean),
    expiresOn,
  };
}

/** Decodes the JWT payload without verifying it — for inspecting `scp`, checklist 1.1. */
export function decodeTokenClaims(accessToken: string): Record<string, unknown> {
  const part = accessToken.split(".")[1];
  if (!part) throw new Error("Access token is not a JWT.");
  const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  return JSON.parse(json) as Record<string, unknown>;
}

/** Drops the cached account so the next call prompts for a different user. */
export async function signOutAll(): Promise<void> {
  if (config.powerbi.accessToken) {
    throw new Error("PBI_ACCESS_TOKEN is set, so there is no cached sign-in to clear. Remove it from .env to switch accounts.");
  }
  const pca = getApp();
  const cache = pca.getTokenCache();
  for (const account of await cache.getAllAccounts()) {
    await cache.removeAccount(account);
  }
}
