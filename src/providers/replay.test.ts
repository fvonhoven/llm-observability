import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hashRequest } from "../hash.ts";
import { ReplayError, recordingClient, replayClient, type ReplayEntry } from "./replay.ts";
import type { ChatRequest } from "./types.ts";

const req: ChatRequest = { model: "claude-haiku-5-5", messages: [{ role: "user", content: "hi" }] };

describe("replay client", () => {
  it("serves recorded responses in order and re-throws recorded errors with latency", async () => {
    const h = hashRequest(req);
    const client = replayClient({
      synthetic: true,
      note: "",
      entries: [
        { requestHash: h, response: { text: "first", inputTokens: 5, outputTokens: 2, latencyMs: 300, stopReason: "end_turn" } },
        { requestHash: h, error: { message: "anthropic 429: rate_limit_error", latencyMs: 150 } },
      ],
    });
    assert.equal((await client(req)).text, "first");
    await assert.rejects(client(req), (e: unknown) => e instanceof ReplayError && e.latencyMs === 150);
    // Queue is drained to its last entry, which is reused.
    await assert.rejects(client(req), ReplayError);
    await assert.rejects(client({ ...req, model: "gpt-4o-mini" }), /no recording/);
  });

  it("recording client captures successes and failures", async () => {
    const entries: ReplayEntry[] = [];
    let n = 0;
    const inner = recordingClient(async () => {
      if (++n === 2) throw new Error("boom");
      return { text: "t", toolCalls: [], usage: { inputTokens: 3, outputTokens: 4 }, latencyMs: 10, model: req.model, stopReason: "end_turn" };
    }, entries);
    await inner(req);
    await assert.rejects(inner(req), /boom/);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]!.response?.inputTokens, 3);
    assert.equal(entries[1]!.error?.message, "Error: boom");
    // What was recorded replays identically.
    const replay = replayClient({ synthetic: false, note: "", entries });
    assert.equal((await replay(req)).usage.outputTokens, 4);
    await assert.rejects(replay(req), ReplayError);
  });
});
