import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BudgetGuard } from "./budget.ts";
import { instrument } from "./instrument.ts";
import { costUsd } from "./pricing.ts";
import type { ChatClient, ChatRequest, ChatResponse } from "./providers/types.ts";
import { memoryStore } from "./store.ts";

const ok = (inputTokens: number, outputTokens: number, latencyMs = 250): ChatResponse => ({
  text: "answer",
  toolCalls: [],
  usage: { inputTokens, outputTokens },
  latencyMs,
  model: "claude-haiku-5-5",
  stopReason: "end_turn",
});

const req = (content: string, model = "claude-haiku-5-5"): ChatRequest => ({ model, messages: [{ role: "user", content }] });

function fixedClock(start = "2026-09-01T10:00:00.000Z"): () => string {
  let t = Date.parse(start);
  return () => new Date((t += 1000)).toISOString();
}

describe("instrument", () => {
  it("records every successful call with hash, tokens, latency and cost (happy path)", async () => {
    const store = memoryStore();
    const client: ChatClient = async () => ok(1000, 200, 333);
    const llm = instrument({ client, store, now: fixedClock() });

    const result = await llm.call("classify", req("Ticket: two charges for one seat"));
    assert.equal(result.kind, "ok");
    if (result.kind !== "ok") return;
    assert.equal(result.response.text, "answer");
    const r = result.record;
    assert.equal(r.feature, "classify");
    assert.equal(r.model, "claude-haiku-5-5");
    assert.equal(r.latencyMs, 333);
    assert.equal(r.inputTokens, 1000);
    assert.equal(r.outputTokens, 200);
    // haiku: 1000 * 1.00 + 200 * 5.00 per million = 0.002
    assert.equal(r.costUsd, costUsd("claude-haiku-5-5", 1000, 200));
    assert.ok(Math.abs(r.costUsd - 0.0002) < 1e-12);
    assert.equal(r.error, null);
    assert.match(r.promptHash, /^[0-9a-f]{12}$/);
    assert.equal(r.promptPreview, "Ticket: two charges for one seat");
    assert.equal(r.timestamp, "2026-09-01T10:00:01.000Z");

    const read = store.readAll();
    assert.equal(read.records.length, 1);
    assert.equal(read.skipped, 0);
    // The prompt itself is never written to the store.
    assert.ok(!store.lines[0]!.includes('"messages"'));
  });

  it("same prompt gives the same hash; different prompt or model gives a different one", async () => {
    const store = memoryStore();
    const llm = instrument({ client: async () => ok(1, 1), store });
    const a = await llm.call("chat", req("hello"));
    const b = await llm.call("chat", req("hello"));
    const c = await llm.call("chat", req("hello!"));
    const d = await llm.call("chat", req("hello", "claude-sonnet-5-5"));
    if (a.kind !== "ok" || b.kind !== "ok" || c.kind !== "ok" || d.kind !== "ok") assert.fail("expected ok");
    assert.equal(a.record.promptHash, b.record.promptHash);
    assert.notEqual(a.record.promptHash, c.record.promptHash);
    assert.notEqual(a.record.promptHash, d.record.promptHash);
  });

  it("records a throwing provider as an error with latency and zero cost (failure recovery)", async () => {
    const store = memoryStore();
    const client: ChatClient = async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("anthropic 529: overloaded_error");
    };
    const llm = instrument({ client, store, now: fixedClock() });
    const result = await llm.call("extract", req("Record: PO-7710"));
    assert.equal(result.kind, "error");
    if (result.kind !== "error") return;
    assert.equal(result.error, "anthropic 529: overloaded_error");
    assert.equal(result.record.costUsd, 0);
    assert.equal(result.record.inputTokens, 0);
    assert.equal(result.record.outputTokens, 0);
    assert.ok(result.record.latencyMs >= 15, `latency was ${result.record.latencyMs}`);
    assert.equal(store.readAll().records[0]!.error, "anthropic 529: overloaded_error");
  });

  it("uses the latency carried by a replayed error when present", async () => {
    const store = memoryStore();
    const client: ChatClient = async () => {
      throw Object.assign(new Error("fetch failed: timeout"), { latencyMs: 30000 });
    };
    const result = await instrument({ client, store }).call("chat", req("x"));
    assert.equal(result.kind, "error");
    if (result.kind === "error") assert.equal(result.record.latencyMs, 30000);
  });

  it("budget guard returns BudgetExceeded and stops calling the provider (failure recovery)", async () => {
    const store = memoryStore();
    let providerCalls = 0;
    const client: ChatClient = async () => {
      providerCalls += 1;
      return ok(100000, 0); // haiku: 100k input tokens = $0.01 per call
    };
    const guard = new BudgetGuard({ chat: 0.025 });
    const llm = instrument({ client, store, guard, now: fixedClock() });

    const kinds: string[] = [];
    for (let i = 0; i < 5; i++) kinds.push((await llm.call("chat", req("hi"))).kind);
    // Calls 1..3 spend 0.01 each; before call 4 spend is 0.03 >= 0.025 so it is blocked.
    assert.deepEqual(kinds, ["ok", "ok", "ok", "budget_exceeded", "budget_exceeded"]);
    assert.equal(providerCalls, 3);
    assert.equal(store.readAll().records.length, 3);

    const last = await llm.call("chat", req("hi"));
    assert.equal(last.kind, "budget_exceeded");
    if (last.kind === "budget_exceeded") {
      assert.equal(last.budget.kind, "BudgetExceeded");
      assert.equal(last.budget.feature, "chat");
      assert.ok(Math.abs(last.budget.spentUsd - 0.03) < 1e-9);
      assert.equal(last.budget.budgetUsd, 0.025);
      assert.equal(last.budget.day, "2026-09-01");
    }

    // Other features are not affected, and a new UTC day resets the spend.
    assert.equal((await llm.call("classify", req("hi"))).kind, "ok");
    assert.equal((await llm.call("chat", req("hi"), "2026-09-02T00:00:00.000Z")).kind, "ok");
  });

  it("guard seeded from existing records remembers spend across a restart", async () => {
    const store = memoryStore();
    const first = instrument({ client: async () => ok(100000, 0), store, guard: new BudgetGuard({ chat: 0.015 }), now: fixedClock() });
    await first.call("chat", req("a"));
    await first.call("chat", req("b"));

    const guard = new BudgetGuard({ chat: 0.015 });
    guard.load(store.readAll().records);
    const second = instrument({ client: async () => ok(1, 1), store, guard, now: fixedClock() });
    assert.equal((await second.call("chat", req("c"))).kind, "budget_exceeded");
  });

  it("previewWidth 0 disables prompt previews", async () => {
    const store = memoryStore();
    const llm = instrument({ client: async () => ok(1, 1), store, previewWidth: 0 });
    const r = await llm.call("chat", req("secret text"));
    if (r.kind === "ok") assert.equal(r.record.promptPreview, "");
    assert.ok(!store.lines[0]!.includes("secret"));
  });
});
