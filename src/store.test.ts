import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileStore, memoryStore, parseJsonl } from "./store.ts";
import type { CallRecord } from "./types.ts";

const rec = (over: Partial<CallRecord> = {}): CallRecord => ({
  id: "r1",
  timestamp: "2026-09-01T10:00:00.000Z",
  feature: "chat",
  model: "claude-haiku-4-5",
  promptHash: "abc",
  promptPreview: "hi",
  latencyMs: 100,
  inputTokens: 10,
  outputTokens: 5,
  costUsd: 0.000035,
  error: null,
  ...over,
});

describe("store", () => {
  it("appends and reads back records from a file (happy path)", () => {
    const dir = mkdtempSync(join(tmpdir(), "llm-obs-"));
    const path = join(dir, "nested", "calls.jsonl");
    const store = fileStore(path);
    store.append(rec({ id: "a" }));
    store.append(rec({ id: "b", error: "boom", costUsd: 0 }));
    const read = store.readAll();
    assert.equal(read.records.length, 2);
    assert.equal(read.skipped, 0);
    assert.deepEqual(read.records.map((r) => r.id), ["a", "b"]);
    assert.equal(read.records[1]!.error, "boom");
    // Exactly one line per record, so a crash between writes loses at most one call.
    assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 2);
  });

  it("skips and counts a truncated JSON line instead of throwing (adversarial)", () => {
    const good = JSON.stringify(rec({ id: "ok1" }));
    const truncated = good.slice(0, 40); // cut mid-object, as a crash during write would
    const text = [good, truncated, JSON.stringify(rec({ id: "ok2" })), ""].join("\n");
    const read = parseJsonl(text);
    assert.equal(read.records.length, 2);
    assert.equal(read.skipped, 1);
    assert.deepEqual(read.skippedLines, [2]);
  });

  it("skips lines that parse but are not call records", () => {
    const text = ['"just a string"', "42", "null", "{}", JSON.stringify({ id: "x", costUsd: "not a number" })].join("\n");
    const read = parseJsonl(text);
    assert.equal(read.records.length, 0);
    assert.equal(read.skipped, 5);
  });

  it("file store with truncate starts empty even if the file had content", () => {
    const dir = mkdtempSync(join(tmpdir(), "llm-obs-"));
    const path = join(dir, "calls.jsonl");
    writeFileSync(path, "garbage\n");
    assert.equal(fileStore(path).readAll().skipped, 1);
    assert.equal(fileStore(path, { truncate: true }).readAll().skipped, 0);
  });

  it("memory store has the same contract", () => {
    const store = memoryStore();
    store.append(rec());
    assert.equal(store.readAll().records.length, 1);
  });
});
