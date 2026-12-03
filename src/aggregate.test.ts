import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { errorsBy, latencyBy, spendBy, summarize, topPrompts } from "./aggregate.ts";
import { renderReport, renderWhatIf } from "./report.ts";
import { parseJsonl } from "./store.ts";
import type { CallRecord } from "./types.ts";
import { reprice } from "./whatif.ts";

let n = 0;
const rec = (over: Partial<CallRecord>): CallRecord => ({
  id: `r${++n}`,
  timestamp: "2026-09-01T10:00:00.000Z",
  feature: "chat",
  model: "claude-sonnet-5-5",
  promptHash: "h1",
  promptPreview: "p",
  latencyMs: 100,
  inputTokens: 1000,
  outputTokens: 100,
  costUsd: 0.003, // sonnet: 1000 * 2 + 100 * 10 per million
  error: null,
  ...over,
});

const records: CallRecord[] = [
  rec({ feature: "summarize", latencyMs: 3000 }),
  rec({ feature: "summarize", latencyMs: 5000 }),
  rec({ feature: "classify", model: "claude-haiku-5-5", promptHash: "h2", inputTokens: 500, outputTokens: 10, costUsd: 0.000055, latencyMs: 400 }),
  rec({ feature: "classify", promptHash: "h3", inputTokens: 500, outputTokens: 10, costUsd: 0.0011, latencyMs: 900 }),
  rec({ feature: "classify", promptHash: "h3", inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 30000, error: "timeout", timestamp: "2026-09-03T10:00:00.000Z" }),
];

describe("aggregate", () => {
  it("spend per feature sums cost and tokens and sorts by spend", () => {
    const rows = spendBy(records, (r) => r.feature);
    assert.deepEqual(rows.map((r) => r.key), ["summarize", "classify"]);
    assert.ok(Math.abs(rows[0]!.costUsd - 0.006) < 1e-12);
    assert.equal(rows[0]!.inputTokens, 2000);
    assert.equal(rows[1]!.calls, 3);
    assert.equal(rows[1]!.errors, 1);
    const total = 0.006 + 0.000055 + 0.0011;
    assert.ok(Math.abs(rows[0]!.share - 0.006 / total) < 1e-12);
  });

  it("spend per model groups across features", () => {
    const rows = spendBy(records, (r) => r.model);
    assert.deepEqual(rows.map((r) => [r.key, r.calls]), [["claude-sonnet-5-5", 4], ["claude-haiku-5-5", 1]]);
  });

  it("latency percentiles include failed calls", () => {
    const rows = latencyBy(records, (r) => r.feature);
    const classify = rows.find((r) => r.key === "classify")!;
    // sorted [400, 900, 30000]: p50 rank ceil(1.5) = 2 -> 900; p95 rank ceil(2.85) = 3 -> 30000
    assert.equal(classify.p50, 900);
    assert.equal(classify.p95, 30000);
    assert.equal(classify.p99, 30000);
    const summarize = rows.find((r) => r.key === "summarize")!;
    assert.equal(summarize.p50, 3000);
    assert.equal(summarize.p95, 5000);
  });

  it("error rate per feature", () => {
    const rows = errorsBy(records, (r) => r.feature);
    assert.deepEqual(rows[0], { key: "classify", calls: 3, errors: 1, rate: 1 / 3 });
    assert.equal(rows[1]!.rate, 0);
  });

  it("top prompts groups by hash and ranks by total spend", () => {
    const rows = topPrompts(records, 2);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.promptHash, "h1");
    assert.equal(rows[0]!.calls, 2);
    assert.equal(rows[1]!.promptHash, "h3");
    assert.equal(rows[1]!.calls, 2); // the failed call still counts as a call
    assert.equal(rows[1]!.avgInputTokens, 250);
  });

  it("summary covers the day window and error rate", () => {
    const s = summarize(records);
    assert.equal(s.calls, 5);
    assert.equal(s.errors, 1);
    assert.equal(s.errorRate, 0.2);
    assert.equal(s.firstDay, "2026-09-01");
    assert.equal(s.lastDay, "2026-09-03");
    assert.equal(s.days, 2);
  });

  it("report renders with a malformed line and with no records at all", () => {
    const lines = records.map((r) => JSON.stringify(r));
    lines.splice(2, 0, lines[0]!.slice(0, 30));
    const read = parseJsonl(lines.join("\n"));
    const text = renderReport(read);
    assert.match(text, /Skipped 1 malformed line: 3/);
    assert.match(text, /Calls: 5/);
    assert.match(text, /30000 ms/);
    assert.doesNotThrow(() => renderReport({ records: [], skipped: 0, skippedLines: [] }));
  });
});

describe("what if repricing", () => {
  it("reprices only the moved feature and model, keeps errors at zero, projects monthly", () => {
    const w = reprice(records, [{ feature: "classify", from: "claude-sonnet-5-5", to: "claude-haiku-5-5" }]);
    const classify = w.rows.find((r) => r.feature === "classify")!;
    assert.equal(classify.calls, 1); // the haiku call and the errored call are not moved
    // moved call: 500 in, 10 out. sonnet 0.0011 -> haiku 0.000055
    assert.ok(Math.abs(classify.savingUsd - 0.001045) < 1e-12);
    assert.ok(Math.abs(classify.projectedUsd - 0.00011) < 1e-12);
    const summarize = w.rows.find((r) => r.feature === "summarize")!;
    assert.equal(summarize.savingUsd, 0);
    assert.equal(w.days, 2);
    assert.ok(Math.abs(w.monthlySavingUsd - (0.001045 / 2) * 30) < 1e-12);
    assert.match(renderWhatIf(w), /claude-sonnet-5-5 -> claude-haiku-5-5/);
  });
});
