// The instrumentation layer. Wraps any ChatClient so that every call, success
// or failure, becomes one CallRecord in the store, and every call is checked
// against the budget guard first. Nothing here throws on a provider failure:
// the failure is returned as a typed result and the record is still written.
import { randomUUID } from "node:crypto";
import type { BudgetExceeded, BudgetGuard } from "./budget.ts";
import { hashRequest, promptPreview } from "./hash.ts";
import { costUsd } from "./pricing.ts";
import type { ChatClient, ChatRequest, ChatResponse } from "./providers/types.ts";
import type { CallStore } from "./store.ts";
import type { CallRecord } from "./types.ts";

export type CallResult =
  | { kind: "ok"; response: ChatResponse; record: CallRecord }
  | { kind: "error"; error: string; record: CallRecord }
  | { kind: "budget_exceeded"; budget: BudgetExceeded };

export type InstrumentOptions = {
  client: ChatClient;
  store: CallStore;
  guard?: BudgetGuard;
  now?: () => string; // injectable clock, ISO string
  previewWidth?: number; // 0 disables prompt previews entirely
};

export type InstrumentedClient = {
  call(feature: string, req: ChatRequest, at?: string): Promise<CallResult>;
};

export function instrument(opts: InstrumentOptions): InstrumentedClient {
  const now = opts.now ?? (() => new Date().toISOString());
  const width = opts.previewWidth ?? 40;

  return {
    async call(feature, req, at) {
      const timestamp = at ?? now();
      if (opts.guard) {
        const check = opts.guard.check(feature, timestamp);
        if (!check.ok) return { kind: "budget_exceeded", budget: check };
      }
      const base = {
        id: randomUUID(),
        timestamp,
        feature,
        model: req.model,
        promptHash: hashRequest(req),
        promptPreview: width > 0 ? promptPreview(req, width) : "",
      };
      const started = performance.now();
      try {
        const response = await opts.client(req);
        const record: CallRecord = {
          ...base,
          // Providers measure their own fetch time. Fall back to ours if missing.
          latencyMs: response.latencyMs ?? Math.round(performance.now() - started),
          inputTokens: response.usage.inputTokens,
          outputTokens: response.usage.outputTokens,
          costUsd: costUsd(req.model, response.usage.inputTokens, response.usage.outputTokens),
          error: null,
        };
        opts.store.append(record);
        opts.guard?.add(record);
        return { kind: "ok", response, record };
      } catch (err) {
        const known = err as { latencyMs?: unknown; message?: unknown };
        const latencyMs =
          typeof known.latencyMs === "number" ? known.latencyMs : Math.round(performance.now() - started);
        const message = err instanceof Error ? err.message : String(err);
        const record: CallRecord = {
          ...base,
          latencyMs,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          error: message.slice(0, 200),
        };
        opts.store.append(record);
        opts.guard?.add(record);
        return { kind: "error", error: record.error!, record };
      }
    },
  };
}
