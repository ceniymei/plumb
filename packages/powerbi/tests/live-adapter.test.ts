import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveAdapter } from "@ceniy/plumb-powerbi";
import type { QueryPlan } from "@ceniy/plumb-spec";

/**
 * The token is the part of this adapter that goes wrong silently.
 *
 * A Power BI token lasts about an hour. A command that runs and exits never
 * meets that; a server does, and when it does, every query comes back 403 and
 * the page reports it as a permissions problem — which sends the reader after a
 * scope that was never missing. Both halves are pinned down here.
 */

function jwt(payload: Record<string, unknown>): string {
  const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.signature`;
}

const expired = jwt({ exp: Math.floor(Date.now() / 1000) - 3600 });
const good = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });

const PLAN: QueryPlan = {
  measures: [{ id: "Total Sales", name: "Total Sales", format: "currency" }],
  groupBy: [{ id: "Region.Region", table: "Region", column: "Region", name: "Region" }],
  orderColumns: [],
  filters: [],
  sort: null,
  limit: 1_000,
} as unknown as QueryPlan;

const ok = () =>
  new Response(JSON.stringify({ results: [{ tables: [{ rows: [{ "Region[Region]": "EU", "[Total Sales]": 1 }] }] }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env["PBI_WORKSPACE_ID"] = "11111111-1111-1111-1111-111111111111";
  process.env["PBI_DATASET_ID"] = "22222222-2222-2222-2222-222222222222";
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function bearer(call: number): string {
  const init = fetchMock.mock.calls[call]![1] as { headers: Record<string, string> };
  return init.headers["Authorization"]!;
}

describe("where the token comes from", () => {
  it("uses a string token as given", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok()));
    await new LiveAdapter(good, "someone").run(PLAN);
    expect(bearer(0)).toBe(`Bearer ${good}`);
  });

  it("asks a token function again on every query, so a long-lived process can be renewed", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok()));

    // A token that has been renewed between the two queries. Capturing it once
    // is exactly the bug: the second query would still carry the first token.
    const tokens = [jwt({ exp: 1, kid: "first" }), jwt({ exp: 2, kid: "second" })];
    let issued = 0;
    const adapter = new LiveAdapter(async () => tokens[issued++]!, "someone");

    await adapter.run(PLAN);
    await adapter.run(PLAN);

    expect(issued).toBe(2);
    expect(bearer(0)).toBe(`Bearer ${tokens[0]}`);
    expect(bearer(1)).toBe(`Bearer ${tokens[1]}`);
  });
});

describe("a rejected query", () => {
  it("blames the expiry, not the scopes, when the token we sent was already dead", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response("Forbidden", { status: 403 })));

    const message = await new LiveAdapter(expired, "someone").run(PLAN).then(
      () => "no error",
      (err: Error) => err.message,
    );

    expect(message).toMatch(/expired at/i);
    expect(message).not.toMatch(/scope/i);
  });

  it("still blames the scopes when the token was live", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response("Forbidden", { status: 403 })));

    await expect(new LiveAdapter(good, "someone").run(PLAN)).rejects.toThrow(/scope/i);
  });

  it("carries the diagnosis in the message, because that is all a page ever sees", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response("Forbidden", { status: 403 })));

    // "executeQueries failed with 403" on its own is a status code, not an answer.
    await expect(new LiveAdapter(expired, "someone").run(PLAN)).rejects.toThrow(/403.+expired/is);
  });
});
