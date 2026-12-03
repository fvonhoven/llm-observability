// Runs the concept once on a small input with a fake client and prints a trace:
// a few calls get recorded, one provider call throws, the chat budget is
// exhausted, and a truncated line in the store is skipped by the report.
import { BudgetGuard } from "../src/budget.ts";
import { instrument } from "../src/instrument.ts";
import type { ChatClient } from "../src/providers/types.ts";
import { renderReport } from "../src/report.ts";
import { memoryStore } from "../src/store.ts";

// Fake provider: answers instantly with token counts derived from the prompt
// length, and fails whenever the prompt contains the word "outage".
const fake: ChatClient = async (req) => {
  const prompt = req.messages[0]!.content;
  if (prompt.includes("outage")) {
    await new Promise((r) => setTimeout(r, 30)); // a real failure takes time too
    throw new Error("anthropic 529: overloaded_error");
  }
  const inputTokens = 200 + prompt.length * 4;
  return {
    text: `(${req.model} answer)`,
    toolCalls: [],
    usage: { inputTokens, outputTokens: 120 },
    latencyMs: 400 + inputTokens,
    model: req.model,
    stopReason: "end_turn",
  };
};

const store = memoryStore();
const guard = new BudgetGuard({ chat: 0.007 }); // 0.7 cents per day for chat, no limit on the rest
let t = Date.parse("2026-09-11T09:00:00Z");
const llm = instrument({ client: fake, store, guard, now: () => new Date((t += 60_000)).toISOString() });

const plan: [string, string, string][] = [
  ["summarize", "claude-sonnet-5-5", "Document: Q3 incident review. Summarize it in five bullet points."],
  ["classify", "claude-sonnet-5-5", "Ticket: My invoice shows two charges for the same seat."],
  ["extract", "claude-sonnet-5-5", "Record: status page outage report, 2026-09-10 03:14 UTC"],
  ["chat", "claude-sonnet-5-5", "Write a long, detailed explanation of every plan we offer, with examples for each tier and a comparison table."],
  ["chat", "claude-sonnet-5-5", "Now do the same for the enterprise add-ons, including SSO, audit logs, and the data residency options."],
  ["chat", "claude-sonnet-5-5", "Thanks. One more: what does error E2201 mean?"],
];

console.log("== Trace ==");
for (const [feature, model, prompt] of plan) {
  const result = await llm.call(feature, { model, messages: [{ role: "user", content: prompt }] });
  const label = `${feature.padEnd(9)} ${model}`;
  if (result.kind === "ok") {
    const r = result.record;
    console.log(`${label}  ok      ${r.latencyMs} ms  ${r.inputTokens}/${r.outputTokens} tok  $${r.costUsd.toFixed(4)}  hash ${r.promptHash}`);
  } else if (result.kind === "error") {
    const r = result.record;
    console.log(`${label}  ERROR   ${r.latencyMs} ms  0/0 tok  $0.0000  ${r.error}`);
  } else {
    const b = result.budget;
    console.log(`${label}  BLOCKED ${b.kind}: ${b.feature} spent $${b.spentUsd.toFixed(4)} of $${b.budgetUsd.toFixed(4)} on ${b.day}; call not made`);
  }
}

// Simulate a crash mid-write: the last line of the store is truncated.
store.lines.push(store.lines[0]!.slice(0, 60));
console.log();
console.log("Store lines:", store.lines.length, "(last one truncated on purpose)");
console.log();
console.log(renderReport(store.readAll(), { title: "Demo report", topN: 3 }));
