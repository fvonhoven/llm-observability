// "What if" repricing: replay the same records under a different routing table
// and report the projected saving. Token counts are held constant, which is the
// optimistic assumption (a smaller model may need more output tokens or a retry).
import { costUsd } from "./pricing.ts";
import type { CallRecord } from "./types.ts";

export type RoutingChange = { feature: string; from: string; to: string };

export type WhatIfRow = {
  feature: string;
  calls: number; // calls affected by the change
  currentUsd: number; // current cost of the whole feature
  projectedUsd: number;
  savingUsd: number;
};

export type WhatIfResult = {
  changes: RoutingChange[];
  rows: WhatIfRow[];
  currentUsd: number;
  projectedUsd: number;
  savingUsd: number;
  days: number; // distinct UTC days in the records
  monthlySavingUsd: number; // saving / days * 30
};

export function reprice(records: CallRecord[], changes: RoutingChange[]): WhatIfResult {
  const byFeature = new Map<string, WhatIfRow>();
  for (const r of records) {
    const row = byFeature.get(r.feature) ?? { feature: r.feature, calls: 0, currentUsd: 0, projectedUsd: 0, savingUsd: 0 };
    const change = changes.find((c) => c.feature === r.feature && c.from === r.model);
    const projected = change && r.error === null ? costUsd(change.to, r.inputTokens, r.outputTokens) : r.costUsd;
    if (change && r.error === null) row.calls += 1;
    row.currentUsd += r.costUsd;
    row.projectedUsd += projected;
    row.savingUsd += r.costUsd - projected;
    byFeature.set(r.feature, row);
  }
  const rows = [...byFeature.values()].sort((a, b) => b.savingUsd - a.savingUsd);
  const currentUsd = rows.reduce((s, r) => s + r.currentUsd, 0);
  const projectedUsd = rows.reduce((s, r) => s + r.projectedUsd, 0);
  const savingUsd = currentUsd - projectedUsd;
  const days = new Set(records.map((r) => r.timestamp.slice(0, 10))).size;
  return {
    changes,
    rows,
    currentUsd,
    projectedUsd,
    savingUsd,
    days,
    monthlySavingUsd: days > 0 ? (savingUsd / days) * 30 : 0,
  };
}
