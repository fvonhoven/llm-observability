// Replays the workload through the real instrumentation layer, writes the JSONL
// store, prints the report, then prints the "what if" repricing table.
//
// Mode is chosen by env vars: with ANTHROPIC_API_KEY and OPENAI_API_KEY set the
// workload runs live and a fresh recording is written to data/replay/workload.live.json.
// Without keys it replays data/replay/workload.live.json if present, else the
// synthetic data/replay/workload.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { BudgetGuard } from "../src/budget.ts";
import { instrument } from "../src/instrument.ts";
import { anthropicClient } from "../src/providers/anthropic.ts";
import { openaiClient } from "../src/providers/openai.ts";
import { recordingClient, replayClient, type ReplayEntry, type ReplayFile } from "../src/providers/replay.ts";
import type { ChatClient } from "../src/providers/types.ts";
import { renderBudgets, renderReport, renderWhatIf } from "../src/report.ts";
import { fileStore } from "../src/store.ts";
import { toRequest, type WorkloadFile } from "../src/workload.ts";
import { reprice } from "../src/whatif.ts";

const STORE_PATH = process.env.LLM_OBS_STORE || "runs/calls.jsonl";
const SYNTHETIC = "data/replay/workload.json";
const LIVE = "data/replay/workload.live.json";

const anthropicKey = process.env.ANTHROPIC_API_KEY;
const openaiKey = process.env.OPENAI_API_KEY;
const live = Boolean(anthropicKey && openaiKey);

const workload = JSON.parse(readFileSync("data/workload.json", "utf8")) as WorkloadFile;

let client: ChatClient;
const recorded: ReplayEntry[] = [];
let source: string;
if (live) {
  const anthropic = anthropicClient(anthropicKey!);
  const openai = openaiClient(openaiKey!);
  client = recordingClient((req) => (req.model.startsWith("gpt") ? openai(req) : anthropic(req)), recorded);
  source = "live API calls, recording to " + LIVE;
} else {
  source = existsSync(LIVE) ? LIVE : SYNTHETIC;
  const file = JSON.parse(readFileSync(source, "utf8")) as ReplayFile;
  client = replayClient(file);
  source += file.synthetic ? " (synthetic fixture, not measured traffic)" : ` (live responses; ${file.note})`;
}

console.log(`Mode: ${live ? "live" : "replay"}`);
console.log(`Source: ${source}`);
console.log(`Store: ${STORE_PATH} (truncated at start)`);
console.log(`Date: ${new Date().toISOString().slice(0, 10)}`);
console.log();

// Budgets are set high enough that the replay is not blocked; the table still
// shows how close each feature came. Lower one to watch the guard fire.
const guard = new BudgetGuard({ summarize: 0.25, classify: 0.10, extract: 0.25, chat: 0.10 });
const store = fileStore(STORE_PATH, { truncate: true });
const llm = instrument({ client, store, guard });

const counts = { ok: 0, error: 0, blocked: 0 };
for (const call of workload.calls) {
  // Every record carries the workload's timestamp, live or replay. The workload is a
  // simulated week; a live run takes minutes, and stamping it with the wall clock made
  // the report call it one day and multiply the monthly projection by seven.
  const result = await llm.call(call.feature, toRequest(call), call.timestamp);
  counts[result.kind === "ok" ? "ok" : result.kind === "error" ? "error" : "blocked"] += 1;
}
console.log(`${live ? "Ran" : "Replayed"} ${workload.calls.length} calls: ${counts.ok} ok, ${counts.error} errors, ${counts.blocked} blocked by budget`);
console.log();

if (live) {
  const file: ReplayFile = { synthetic: false, note: `Recorded live on ${new Date().toISOString()}`, entries: recorded };
  writeFileSync(LIVE, JSON.stringify(file, null, 2) + "\n");
  console.log(`Recorded ${recorded.length} responses to ${LIVE}`);
  console.log();
}

const read = store.readAll();
console.log(renderReport(read, { title: `LLM call report (${live ? "live" : "replay"})` }));
console.log();
console.log(renderBudgets(guard, read.records));
console.log();
console.log("== What if: route classify and extract to claude-haiku-5-5 ==");
console.log(
  renderWhatIf(
    reprice(read.records, [
      { feature: "classify", from: "claude-sonnet-5-5", to: "claude-haiku-5-5" },
      { feature: "extract", from: "claude-sonnet-5-5", to: "claude-haiku-5-5" },
    ]),
  ),
);
