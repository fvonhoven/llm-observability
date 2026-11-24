// Pure aggregation over call records. No I/O, no formatting.
import { percentiles } from "./percentile.ts";
import type { CallRecord } from "./types.ts";

export type SpendRow = {
  key: string;
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  share: number; // 0..1 of total cost
};

export type LatencyRow = { key: string; calls: number; p50: number; p95: number; p99: number; max: number };

export type ErrorRow = { key: string; calls: number; errors: number; rate: number };

export type PromptRow = {
  promptHash: string;
  feature: string;
  model: string;
  preview: string;
  calls: number;
  costUsd: number;
  avgInputTokens: number;
};

export type Summary = {
  calls: number;
  errors: number;
  errorRate: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  firstDay: string | null;
  lastDay: string | null;
  days: number;
};

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const arr = m.get(k);
    if (arr) arr.push(it);
    else m.set(k, [it]);
  }
  return m;
}

export function spendBy(records: CallRecord[], key: (r: CallRecord) => string): SpendRow[] {
  const total = records.reduce((s, r) => s + r.costUsd, 0);
  const rows: SpendRow[] = [];
  for (const [k, group] of groupBy(records, key)) {
    const costUsd = group.reduce((s, r) => s + r.costUsd, 0);
    rows.push({
      key: k,
      calls: group.length,
      errors: group.filter((r) => r.error !== null).length,
      inputTokens: group.reduce((s, r) => s + r.inputTokens, 0),
      outputTokens: group.reduce((s, r) => s + r.outputTokens, 0),
      costUsd,
      share: total > 0 ? costUsd / total : 0,
    });
  }
  return rows.sort((a, b) => b.costUsd - a.costUsd);
}

// Latency includes failed calls: a timeout that took 30 s is part of the user's experience.
export function latencyBy(records: CallRecord[], key: (r: CallRecord) => string): LatencyRow[] {
  const rows: LatencyRow[] = [];
  for (const [k, group] of groupBy(records, key)) {
    const values = group.map((r) => r.latencyMs);
    const [p50, p95, p99] = percentiles(values, [50, 95, 99]) as [number, number, number];
    rows.push({ key: k, calls: group.length, p50, p95, p99, max: Math.max(...values) });
  }
  return rows.sort((a, b) => b.p95 - a.p95);
}

export function errorsBy(records: CallRecord[], key: (r: CallRecord) => string): ErrorRow[] {
  const rows: ErrorRow[] = [];
  for (const [k, group] of groupBy(records, key)) {
    const errors = group.filter((r) => r.error !== null).length;
    rows.push({ key: k, calls: group.length, errors, rate: group.length ? errors / group.length : 0 });
  }
  return rows.sort((a, b) => b.rate - a.rate);
}

export function topPrompts(records: CallRecord[], n = 5): PromptRow[] {
  const rows: PromptRow[] = [];
  for (const [hash, group] of groupBy(records, (r) => r.promptHash)) {
    const first = group[0]!;
    const inputTokens = group.reduce((s, r) => s + r.inputTokens, 0);
    rows.push({
      promptHash: hash,
      feature: first.feature,
      model: first.model,
      preview: first.promptPreview,
      calls: group.length,
      costUsd: group.reduce((s, r) => s + r.costUsd, 0),
      avgInputTokens: group.length ? Math.round(inputTokens / group.length) : 0,
    });
  }
  return rows.sort((a, b) => b.costUsd - a.costUsd).slice(0, n);
}

export function summarize(records: CallRecord[]): Summary {
  const days = [...new Set(records.map((r) => r.timestamp.slice(0, 10)))].sort();
  const errors = records.filter((r) => r.error !== null).length;
  return {
    calls: records.length,
    errors,
    errorRate: records.length ? errors / records.length : 0,
    costUsd: records.reduce((s, r) => s + r.costUsd, 0),
    inputTokens: records.reduce((s, r) => s + r.inputTokens, 0),
    outputTokens: records.reduce((s, r) => s + r.outputTokens, 0),
    firstDay: days[0] ?? null,
    lastDay: days[days.length - 1] ?? null,
    days: days.length,
  };
}
