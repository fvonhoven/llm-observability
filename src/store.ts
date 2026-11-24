// Append-only JSONL store. One line per call record. Reading tolerates damage:
// a line that fails to parse (truncated write, disk full, editor mishap) is
// skipped and counted, never thrown.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { CallRecord } from "./types.ts";

export type ReadResult = { records: CallRecord[]; skipped: number; skippedLines: number[] };

export type CallStore = {
  append(record: CallRecord): void;
  readAll(): ReadResult;
};

const REQUIRED: (keyof CallRecord)[] = ["id", "timestamp", "feature", "model", "latencyMs", "inputTokens", "outputTokens", "costUsd"];

export function parseLine(line: string): CallRecord | null {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const rec = obj as Record<string, unknown>;
  for (const key of REQUIRED) if (!(key in rec)) return null;
  if (typeof rec.costUsd !== "number" || typeof rec.latencyMs !== "number") return null;
  return {
    ...(rec as unknown as CallRecord),
    promptHash: typeof rec.promptHash === "string" ? rec.promptHash : "",
    promptPreview: typeof rec.promptPreview === "string" ? rec.promptPreview : "",
    error: typeof rec.error === "string" ? rec.error : null,
  };
}

export function parseJsonl(text: string): ReadResult {
  const records: CallRecord[] = [];
  const skippedLines: number[] = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (line.trim() === "") return;
    const rec = parseLine(line);
    if (rec) records.push(rec);
    else skippedLines.push(i + 1);
  });
  return { records, skipped: skippedLines.length, skippedLines };
}

export function fileStore(path: string, opts: { truncate?: boolean } = {}): CallStore {
  mkdirSync(dirname(path), { recursive: true });
  if (opts.truncate || !existsSync(path)) writeFileSync(path, "");
  return {
    append(record) {
      appendFileSync(path, JSON.stringify(record) + "\n");
    },
    readAll() {
      return parseJsonl(readFileSync(path, "utf8"));
    },
  };
}

// In-memory store with the same contract. Used by tests and the demo.
export function memoryStore(): CallStore & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    append(record) {
      lines.push(JSON.stringify(record));
    },
    readAll() {
      return parseJsonl(lines.join("\n"));
    },
  };
}
