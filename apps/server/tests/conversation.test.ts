import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { buildFixtureCatalog } from "@ceniy/plumb-spec/fixture";
import { send, startConversation } from "../src/conversation.js";

/**
 * The model is a network call, and network calls fail.
 *
 * Letting that escape took the whole request down: a 500 and the words
 * "Internal error" in place of a page that, a second earlier, was showing a
 * perfectly good report. The report is still valid — nothing about it depends on
 * the call that just failed — so it stays, and the failure is one more turn.
 */

const catalog = buildFixtureCatalog();

vi.mock("@ceniy/plumb-generate", () => ({
  generateReport: vi.fn(),
  refineReport: vi.fn(),
}));

const generated = vi.mocked(await import("@ceniy/plumb-generate"));
const generate = generated.generateReport;
const refine = generated.refineReport;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("when the model cannot be reached", () => {
  it("records a failed turn instead of throwing", async () => {
    generate.mockRejectedValue(new Error("connect ETIMEDOUT"));

    const conversation = startConversation();
    const turn = await send(conversation, "How is each category performing?", catalog);

    expect(turn.outcome).toBe("failed");
    expect(turn.note).toContain("could not be reached");
    expect(turn.note).toContain("connect ETIMEDOUT");
    expect(conversation.turns).toHaveLength(1);
  });

  it("leaves a report that already exists standing", async () => {
    const conversation = startConversation();
    // A report is already on the screen; the next message fails.
    conversation.spec = { title: "kept" } as never;

    refine.mockRejectedValue(new Error("429 rate limit"));
    const turn = await send(conversation, "only Europe", catalog);

    expect(turn.outcome).toBe("failed");
    expect(conversation.spec).toEqual({ title: "kept" });
  });
});
