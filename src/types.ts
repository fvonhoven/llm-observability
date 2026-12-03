// Shared types for the instrumentation layer and the report layer.

export const FEATURES = ["summarize", "classify", "extract", "chat"] as const;
export type Feature = (typeof FEATURES)[number];

export const MODELS = ["claude-sonnet-5-5", "claude-haiku-5-5", "gpt-4o-mini"] as const;
export type Model = (typeof MODELS)[number];

// One line in the JSONL store. Every model call produces exactly one record,
// whether it succeeded or threw.
export type CallRecord = {
  id: string;
  timestamp: string; // ISO 8601, UTC
  feature: string;
  model: string;
  promptHash: string; // sha256 prefix of system + messages, never the prompt itself
  promptPreview: string; // first characters of the last user message, for the top-N table
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number; // 0 for errors
  error: string | null; // null on success, short message on failure
};
