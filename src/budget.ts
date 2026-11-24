// Per-feature daily budget. The guard is a pure accounting object: it never
// makes calls and never throws. Callers ask before a call and add after one.
import type { CallRecord } from "./types.ts";

export type BudgetOk = { ok: true; feature: string; day: string; spentUsd: number; budgetUsd: number | null; remainingUsd: number | null };
export type BudgetExceeded = { ok: false; kind: "BudgetExceeded"; feature: string; day: string; spentUsd: number; budgetUsd: number };
export type BudgetCheck = BudgetOk | BudgetExceeded;

export type BudgetConfig = Record<string, number>; // feature -> USD per UTC day

export function dayKey(timestamp: string): string {
  return timestamp.slice(0, 10);
}

export class BudgetGuard {
  #budgets: BudgetConfig;
  #spent = new Map<string, number>(); // `${feature}|${day}` -> USD

  constructor(budgets: BudgetConfig) {
    this.#budgets = budgets;
  }

  // Seed from existing records so a restart does not reset the day's spend.
  load(records: CallRecord[]): void {
    for (const r of records) this.add(r);
  }

  add(record: CallRecord): void {
    const key = `${record.feature}|${dayKey(record.timestamp)}`;
    this.#spent.set(key, (this.#spent.get(key) ?? 0) + record.costUsd);
  }

  spent(feature: string, day: string): number {
    return this.#spent.get(`${feature}|${day}`) ?? 0;
  }

  // Exceeded means the money already spent today is at or over the line.
  // The call that crosses the line is allowed; the next one is not. A stricter
  // guard would need a token estimate before the call, which this repo does not do.
  check(feature: string, timestamp: string): BudgetCheck {
    const day = dayKey(timestamp);
    const spentUsd = this.spent(feature, day);
    const budgetUsd = this.#budgets[feature];
    if (budgetUsd === undefined) return { ok: true, feature, day, spentUsd, budgetUsd: null, remainingUsd: null };
    if (spentUsd >= budgetUsd) return { ok: false, kind: "BudgetExceeded", feature, day, spentUsd, budgetUsd };
    return { ok: true, feature, day, spentUsd, budgetUsd, remainingUsd: budgetUsd - spentUsd };
  }

  budgets(): BudgetConfig {
    return { ...this.#budgets };
  }
}
