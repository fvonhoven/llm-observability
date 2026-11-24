import { createHash } from "node:crypto";
import type { ChatRequest } from "./providers/types.ts";

// Short sha256 prefix. 12 hex chars is plenty for grouping and stays readable in a table.
export function shortHash(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 12);
}

// Hash of everything that determines the prompt: model, system text and messages.
// Stored in the call record instead of the prompt so the log never holds user data.
export function hashRequest(req: ChatRequest): string {
  return shortHash(JSON.stringify({ model: req.model, system: req.system ?? "", messages: req.messages }));
}

export function promptPreview(req: ChatRequest, width = 40): string {
  const last = [...req.messages].reverse().find((m) => m.role === "user");
  const text = (last?.content ?? "").replace(/\s+/g, " ").trim();
  return text.length > width ? text.slice(0, width - 3) + "..." : text;
}
