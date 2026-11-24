// Turns aggregates into the text dashboard. Everything here returns strings;
// the scripts decide where to print them.
import { errorsBy, latencyBy, spendBy, summarize, topPrompts } from "./aggregate.ts";
import type { BudgetGuard } from "./budget.ts";
import type { ReadResult } from "./store.ts";
import { fmt, renderTable } from "./table.ts";
import type { CallRecord } from "./types.ts";
import type { WhatIfResult } from "./whatif.ts";

const R = "r" as const;
const L = "l" as const;

export function renderSummary(read: ReadResult): string {
  const s = summarize(read.records);
  const lines = [
    `Calls: ${s.calls}   Errors: ${s.errors} (${fmt.pct(s.errorRate)})   Spend: ${fmt.usd(s.costUsd)}   ` +
      `Tokens in/out: ${fmt.int(s.inputTokens)}/${fmt.int(s.outputTokens)}`,
    s.firstDay ? `Window: ${s.firstDay} to ${s.lastDay} (${s.days} day${s.days === 1 ? "" : "s"})` : "Window: no records",
  ];
  if (read.skipped > 0) {
    lines.push(`Skipped ${read.skipped} malformed line${read.skipped === 1 ? "" : "s"}: ${read.skippedLines.join(", ")}`);
  }
  return lines.join("\n");
}

export function renderSpend(records: CallRecord[], by: "feature" | "model"): string {
  const rows = spendBy(records, (r) => r[by]);
  return renderTable(
    [by, "calls", "errors", "tokens in", "tokens out", "spend", "share"],
    rows.map((r) => [r.key, String(r.calls), String(r.errors), fmt.int(r.inputTokens), fmt.int(r.outputTokens), fmt.usd(r.costUsd), fmt.pct(r.share)]),
    [L, R, R, R, R, R, R],
  );
}

export function renderLatency(records: CallRecord[]): string {
  const rows = latencyBy(records, (r) => r.feature);
  return renderTable(
    ["feature", "calls", "p50", "p95", "p99", "max"],
    rows.map((r) => [r.key, String(r.calls), fmt.ms(r.p50), fmt.ms(r.p95), fmt.ms(r.p99), fmt.ms(r.max)]),
    [L, R, R, R, R, R],
  );
}

export function renderErrors(records: CallRecord[]): string {
  const rows = errorsBy(records, (r) => r.feature);
  return renderTable(
    ["feature", "calls", "errors", "error rate"],
    rows.map((r) => [r.key, String(r.calls), String(r.errors), fmt.pct(r.rate)]),
    [L, R, R, R],
  );
}

export function renderTopPrompts(records: CallRecord[], n = 5): string {
  const rows = topPrompts(records, n);
  return renderTable(
    ["prompt hash", "feature", "model", "calls", "avg in", "spend", "preview"],
    rows.map((r) => [r.promptHash, r.feature, r.model, String(r.calls), fmt.int(r.avgInputTokens), fmt.usd(r.costUsd), r.preview]),
    [L, L, L, R, R, R, L],
  );
}

export function renderBudgets(guard: BudgetGuard, records: CallRecord[]): string {
  const days = [...new Set(records.map((r) => r.timestamp.slice(0, 10)))].sort();
  const lastDay = days[days.length - 1];
  if (!lastDay) return "(no records)";
  const rows = Object.entries(guard.budgets()).map(([feature, budget]) => {
    const spent = guard.spent(feature, lastDay);
    const state = spent >= budget ? "EXCEEDED" : fmt.pct(spent / budget) + " used";
    return [feature, fmt.usd(budget, 2), fmt.usd(spent), state];
  });
  return `Daily budgets on ${lastDay}:\n` + renderTable(["feature", "budget/day", "spent", "state"], rows, [L, R, R, L]);
}

export function renderWhatIf(w: WhatIfResult): string {
  const header = w.changes.map((c) => `${c.feature}: ${c.from} -> ${c.to}`).join("; ");
  const table = renderTable(
    ["feature", "moved calls", "current", "projected", "saving"],
    w.rows.map((r) => [r.feature, String(r.calls), fmt.usd(r.currentUsd), fmt.usd(r.projectedUsd), fmt.usd(r.savingUsd)]),
    [L, R, R, R, R],
  );
  const total =
    `Total: ${fmt.usd(w.currentUsd)} -> ${fmt.usd(w.projectedUsd)}, saving ${fmt.usd(w.savingUsd)} ` +
    `(${fmt.pct(w.currentUsd > 0 ? w.savingUsd / w.currentUsd : 0)}) over ${w.days} day${w.days === 1 ? "" : "s"}\n` +
    `Projected monthly saving (saving / days * 30, tokens held constant): ${fmt.usd(w.monthlySavingUsd, 2)}`;
  return `Routing change: ${header}\n\n${table}\n\n${total}`;
}

export function renderReport(read: ReadResult, opts: { title?: string; topN?: number } = {}): string {
  const r = read.records;
  return [
    `== ${opts.title ?? "LLM call report"} ==`,
    renderSummary(read),
    "",
    "-- Spend per feature --",
    renderSpend(r, "feature"),
    "",
    "-- Spend per model --",
    renderSpend(r, "model"),
    "",
    "-- Latency per feature (all calls, including errors) --",
    renderLatency(r),
    "",
    "-- Error rate per feature --",
    renderErrors(r),
    "",
    `-- Top ${opts.topN ?? 5} prompts by spend --`,
    renderTopPrompts(r, opts.topN ?? 5),
  ].join("\n");
}
