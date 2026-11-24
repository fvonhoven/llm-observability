// Workload file shape and the helper that turns one entry into a ChatRequest.
// Shared by the fixture generator and the measure script so both hash the
// same request and the replay lookup matches.
import type { ChatRequest } from "./providers/types.ts";

export type WorkloadCall = {
  timestamp: string;
  feature: string;
  model: string;
  system: string;
  prompt: string;
  maxTokens: number;
};

export type WorkloadFile = { synthetic: boolean; calls: WorkloadCall[] };

export function toRequest(c: WorkloadCall): ChatRequest {
  return { model: c.model, system: c.system, messages: [{ role: "user", content: c.prompt }], maxTokens: c.maxTokens };
}
