import { decodeTokenClaims } from "@ceniy/plumb-powerbi";
import { bold, dim, green, red, heading } from "./args.js";

/**
 * A 401 from the Power BI API arrives with an empty body more often than not,
 * which leaves you guessing between four unrelated causes. The token itself
 * carries most of the answer, so print it rather than speculate.
 */

const POWERBI_RESOURCE = "https://analysis.windows.net/powerbi/api";

export function describeToken(accessToken: string): void {
  let claims: Record<string, unknown>;
  try {
    claims = decodeTokenClaims(accessToken);
  } catch {
    console.log(red("  The token is not a readable JWT."));
    return;
  }

  const aud = String(claims["aud"] ?? "");
  const tid = String(claims["tid"] ?? "");
  const upn = String(claims["upn"] ?? claims["unique_name"] ?? claims["preferred_username"] ?? "");
  const scp = String(claims["scp"] ?? "");
  const exp = typeof claims["exp"] === "number" ? new Date(claims["exp"] * 1000) : null;

  console.log("  the token says:");
  console.log(`    aud   ${aud || dim("(none)")}`);
  console.log(`    tid   ${tid || dim("(none)")}`);
  console.log(`    upn   ${upn || dim("(none)")}`);
  console.log(`    scp   ${scp || dim("(none)")}`);
  console.log(`    exp   ${exp ? exp.toISOString() : dim("(none)")}`);

  console.log("");

  // Audience is the single most common mistake and the easiest to prove.
  if (aud && !aud.includes("analysis.windows.net/powerbi")) {
    console.log(red(`  Wrong audience. This token is for ${aud}, not the Power BI API.`));
    console.log(`  Request it with ${bold("--resource " + POWERBI_RESOURCE)}`);
    return;
  }
  if (aud) console.log(green("  Audience is the Power BI API."));

  if (exp && exp.getTime() < Date.now()) {
    console.log(red(`  Expired at ${exp.toISOString()}. Get a fresh one.`));
    return;
  }

  const configuredTenant = process.env["PBI_TENANT_ID"];
  if (configuredTenant && tid && configuredTenant.toLowerCase() !== tid.toLowerCase()) {
    console.log(red(`  Tenant mismatch: token is from ${tid}, PBI_TENANT_ID says ${configuredTenant}.`));
    return;
  }
  if (tid) console.log(dim(`  Issued by tenant ${tid} - check that is the tenant your Fabric workspace lives in.`));
}

/**
 * The ordered list of things that produce a 401 here. Ordered by how often it is
 * actually the cause, not by how dramatic it sounds — the tenant setting is last
 * because it produces a 403 more often than a 401, and because it is the only
 * one that needs someone else to fix it.
 */
export function explain401(
  res: { status: number; headers: Headers },
  body: string,
  accessToken: string,
  /** The scope this particular endpoint requires, when it is known. */
  requiredScope?: string,
): void {
  heading(`${res.status} from the Power BI API`);

  const wwwAuth = res.headers.get("WWW-Authenticate");
  const requestId = res.headers.get("RequestId") ?? res.headers.get("x-ms-request-id");
  const errorInfo = res.headers.get("x-powerbi-error-info");

  if (wwwAuth) console.log(`  WWW-Authenticate: ${wwwAuth}`);
  if (errorInfo) console.log(`  x-powerbi-error-info: ${errorInfo}`);
  if (requestId) console.log(dim(`  RequestId: ${requestId}`));
  console.log(body.trim() ? `  body: ${body.slice(0, 500)}` : dim("  body: (empty, which is normal for a 401 here)"));

  console.log("");
  const scp = tokenScopes(accessToken);
  describeToken(accessToken);

  // Power BI answers "your token does not carry the scope for this endpoint"
  // with a bare 401 and an empty body, which looks identical to a broken sign-in.
  // When we know what the endpoint wanted, that ambiguity is removable.
  if (requiredScope && scp.length > 0 && !scp.includes(requiredScope)) {
    console.log("");
    console.log(red(`  This endpoint needs ${bold(requiredScope)}, and the token does not carry it.`));
    console.log(`  Granted: ${scp.join(", ")}`);
    console.log("");
    console.log("  Add it to the app registration: Entra portal -> your app -> API permissions");
    console.log(`  -> + Add a permission -> Power BI Service -> Delegated -> ${requiredScope},`);
    console.log("  then sign out of the CLI so a new token is issued:");
    console.log("");
    console.log("    npm run verify:access -- --signout");
    return;
  }

  console.log("");
  console.log(bold("  A 401 is authentication, not permissions."));
  console.log("  Signing in as a tenant administrator will not fix it, and if it appears to,");
  console.log("  you have changed what you are testing. In likelihood order:");
  console.log("");
  console.log("   1. " + bold("The token lacks the scope this endpoint needs.") + " Compare scp above");
  console.log("      against what the endpoint documents. Power BI reports this as a bare 401.");
  console.log("   2. " + bold("The user has no Fabric or Power BI licence.") + " Assign one at");
  console.log("      admin.microsoft.com -> Users -> Active users -> the user -> Licenses and apps,");
  console.log("      then have that user open app.fabric.microsoft.com once to provision the account.");
  console.log("   3. " + bold("The token came from the wrong tenant.") + " `az login` picks a default;");
  console.log("      force it with " + bold("az login --tenant <your-tenant-id> --allow-no-subscriptions") + ".");
  console.log("   4. The tenant setting. Last, because it usually returns 403 rather than 401,");
  console.log("      and because it is the only one you cannot fix yourself.");
}

function tokenScopes(accessToken: string): string[] {
  try {
    return String(decodeTokenClaims(accessToken)["scp"] ?? "").split(" ").filter(Boolean);
  } catch {
    return [];
  }
}
