import { afterEach, describe, expect, it } from "vitest";
import { acquireToken } from "@ceniy/plumb-powerbi";

/**
 * The supplied-token path exists so a POC is not blocked on an app registration.
 * It is still an auth path, so its failure modes are pinned down here — every
 * one of them otherwise surfaces as a bare 401, which reads like a permissions
 * problem and sends you looking in the wrong place.
 */

function jwt(payload: Record<string, unknown>): string {
  const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.signature`;
}

const POWERBI_AUDIENCE = "https://analysis.windows.net/powerbi/api";
const inAnHour = Math.floor(Date.now() / 1000) + 3600;
const anHourAgo = Math.floor(Date.now() / 1000) - 3600;

afterEach(() => {
  delete process.env["PBI_ACCESS_TOKEN"];
});

const SCOPES = [`${POWERBI_AUDIENCE}/Dataset.Read.All`];

describe("a supplied bearer token", () => {
  it("is used in place of a sign-in, and reports whose it is", async () => {
    process.env["PBI_ACCESS_TOKEN"] = jwt({
      aud: POWERBI_AUDIENCE,
      upn: "tester@contoso.example",
      scp: "Dataset.Read.All Workspace.Read.All",
      exp: inAnHour,
    });

    const token = await acquireToken(SCOPES);
    expect(token.account).toBe("tester@contoso.example");
    expect(token.scopes).toContain("Dataset.Read.All");
    expect(token.expiresOn?.getTime()).toBe(inAnHour * 1000);
  });

  it("says so when it has expired, rather than letting it 401", async () => {
    process.env["PBI_ACCESS_TOKEN"] = jwt({ aud: POWERBI_AUDIENCE, upn: "t@x.example", exp: anHourAgo });
    await expect(acquireToken(SCOPES)).rejects.toThrow(/expired/i);
  });

  it("catches a token issued for the wrong API", async () => {
    process.env["PBI_ACCESS_TOKEN"] = jwt({ aud: "https://management.azure.com/", upn: "t@x.example", exp: inAnHour });
    await expect(acquireToken(SCOPES)).rejects.toThrow(/not the Power BI API/);
  });

  it("survives a pasted 'Bearer ' prefix and stray quotes", async () => {
    const bare = jwt({ aud: POWERBI_AUDIENCE, upn: "t@x.example", exp: inAnHour });
    process.env["PBI_ACCESS_TOKEN"] = `"Bearer ${bare}"`;

    const token = await acquireToken(SCOPES);
    expect(token.accessToken).toBe(bare);
  });

  it("rejects something that is not a token at all", async () => {
    process.env["PBI_ACCESS_TOKEN"] = "paste-your-token-here";
    await expect(acquireToken(SCOPES)).rejects.toThrow(/not a JWT/);
  });
});
