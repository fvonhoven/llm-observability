// Prints the dashboard for an existing JSONL store.
//   node scripts/report.ts [path/to/calls.jsonl] [--top N]
// Defaults to LLM_OBS_STORE or runs/calls.jsonl (written by npm run measure).
import { existsSync } from "node:fs";
import { renderReport } from "../src/report.ts";
import { fileStore } from "../src/store.ts";

const args = process.argv.slice(2);
const topIdx = args.indexOf("--top");
const topN = topIdx >= 0 ? Number(args[topIdx + 1]) || 5 : 5;
const path = args.find((a, i) => !a.startsWith("--") && i !== topIdx + 1) ?? process.env.LLM_OBS_STORE ?? "runs/calls.jsonl";

if (!existsSync(path)) {
  console.error(`no store at ${path}. Run "npm run measure" first or pass a path.`);
  process.exit(1);
}

console.log(renderReport(fileStore(path).readAll(), { title: `LLM call report: ${path}`, topN }));
