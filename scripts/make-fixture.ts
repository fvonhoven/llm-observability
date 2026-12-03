// Generates the synthetic workload and its replay recording with a seeded PRNG.
// Deterministic: running it again produces byte-identical files.
//
//   data/workload.json         what the product sends: timestamp, feature, model, prompt
//   data/replay/workload.json  what the providers answered, keyed by request hash
//
// The token counts, latencies and errors are invented to look like a week of
// recorded traffic. They are not measurements. Live runs record real ones.
import { writeFileSync } from "node:fs";
import { hashRequest } from "../src/hash.ts";
import type { ReplayEntry, ReplayFile } from "../src/providers/replay.ts";
import { toRequest, type WorkloadCall } from "../src/workload.ts";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20260901);
const between = (lo: number, hi: number) => Math.round(lo + rand() * (hi - lo));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;

type Spec = {
  feature: string;
  count: number;
  models: readonly { model: string; weight: number }[];
  system: string;
  prompts: readonly string[];
  tokens: { in: [number, number]; out: [number, number] };
  latency: Record<string, [number, number]>;
};

const TICKETS = [
  "My invoice for August shows two charges for the same seat.",
  "The export button does nothing on Firefox 130.",
  "Can you add dark mode to the mobile app?",
  "How do I change the email on my account?",
  "We were charged after cancelling the plan last month.",
  "Search returns results from a workspace I left.",
  "Please delete my account and all my data.",
  "Webhook deliveries stopped at 03:14 UTC and never resumed.",
  "Is there a student discount?",
  "The PDF import drops every table after page 12.",
  "Our SSO login loops back to the sign in page.",
  "Requesting an SOC 2 report for our vendor review.",
];

const DOCS = [
  "Q3 platform incident review: 3 Sev-2 incidents, root causes and follow-ups",
  "Vendor contract renewal for the data warehouse, 42 pages",
  "Customer interview notes, enterprise segment, 14 interviews",
  "Design doc: moving the ingestion pipeline from cron to queue workers",
  "Board deck draft: hiring plan and burn rate for FY27",
  "Support retrospective: top 20 ticket themes in August",
  "Security audit findings and remediation plan, 31 items",
  "Product requirements: usage based billing, v2",
];

const RECORDS = [
  "Order #A1938: 3x Model K keyboard, ship to Austin TX, net 30",
  "Invoice 2291 from Northwind Supplies, due 2026-10-01, total 4,820.00 USD",
  "Resume: staff engineer, 11 years, Go and TypeScript, Denver",
  "Lease agreement, 1200 sq ft office, 36 months, 2 months free",
  "Lab report: sample 44-B, pH 7.2, turbidity 1.1 NTU, collected 08-30",
  "Purchase order PO-7710, 120 units SKU 3391, delivery by 09-20",
  "Insurance claim 55812, water damage, estimate 9,300 USD",
  "Job posting: data platform lead, remote US, 190k to 240k",
  "Meeting notes 09-03: decided to sunset the v1 API on 2027-01-31",
  "Receipt: 2 nights hotel, 418.60 USD, client visit",
];

const CHATS = [
  "How do I rotate the API key without downtime?",
  "Write a release note for the new export feature.",
  "Explain the difference between our Team and Business plans.",
  "Draft a polite reply to a customer asking for a refund.",
  "What does error E2201 mean and how do I fix it?",
  "Summarize what changed in the billing page this month.",
  "Give me three subject lines for the onboarding email.",
  "Why is my dashboard showing yesterday's numbers?",
  "Turn these bullet points into a paragraph for the changelog.",
  "Is it safe to delete the staging workspace?",
];

const SPECS: Spec[] = [
  {
    feature: "summarize",
    count: 20,
    models: [{ model: "claude-sonnet-5-5", weight: 1 }],
    system: "You summarize internal documents in five bullet points for a busy reader.",
    prompts: DOCS.map((d) => `Document: ${d}. Summarize it in five bullet points.`),
    tokens: { in: [1500, 3200], out: [180, 420] },
    latency: { "claude-sonnet-5-5": [2200, 5500] },
  },
  {
    feature: "classify",
    count: 40,
    models: [
      { model: "claude-sonnet-5-5", weight: 0.8 },
      { model: "claude-haiku-5-5", weight: 0.2 },
    ],
    system: "Classify the support ticket as one of: billing, bug, feature, account, other. Reply with the label only.",
    prompts: TICKETS.map((t) => `Ticket: ${t}`),
    tokens: { in: [280, 620], out: [3, 12] },
    latency: { "claude-sonnet-5-5": [700, 1600], "claude-haiku-5-5": [350, 900] },
  },
  {
    feature: "extract",
    count: 30,
    models: [{ model: "claude-sonnet-5-5", weight: 1 }],
    system: "Extract every named entity, date, amount and identifier from the record as JSON.",
    prompts: RECORDS.map((r) => `Record: ${r}`),
    tokens: { in: [900, 2100], out: [120, 320] },
    latency: { "claude-sonnet-5-5": [1800, 4200] },
  },
  {
    feature: "chat",
    count: 30,
    models: [
      { model: "gpt-4o-mini", weight: 0.6 },
      { model: "claude-sonnet-5-5", weight: 0.4 },
    ],
    system: "You are the in-app assistant for a SaaS analytics product. Be brief and accurate.",
    prompts: CHATS,
    tokens: { in: [450, 1600], out: [90, 480] },
    latency: { "gpt-4o-mini": [600, 1900], "claude-sonnet-5-5": [1500, 4000] },
  },
];

const ERRORS = [
  { message: "anthropic 429: rate_limit_error", latency: [120, 400] as [number, number] },
  { message: "anthropic 529: overloaded_error", latency: [800, 2500] as [number, number] },
  { message: "fetch failed: timeout after 30000 ms", latency: [30000, 30000] as [number, number] },
  { message: "openai 500: server_error", latency: [900, 3000] as [number, number] },
];

function weightedModel(spec: Spec): string {
  const r = rand();
  let acc = 0;
  for (const m of spec.models) {
    acc += m.weight;
    if (r < acc) return m.model;
  }
  return spec.models[spec.models.length - 1]!.model;
}

const START = Date.UTC(2026, 8, 1); // 2026-09-01
const DAYS = 7;

const calls: WorkloadCall[] = [];
for (const spec of SPECS) {
  for (let i = 0; i < spec.count; i++) {
    const day = Math.floor(rand() * DAYS);
    const secondOfDay = between(8 * 3600, 20 * 3600); // business hours, UTC
    calls.push({
      timestamp: new Date(START + day * 86400000 + secondOfDay * 1000).toISOString(),
      feature: spec.feature,
      model: weightedModel(spec),
      system: spec.system,
      prompt: pick(spec.prompts),
      maxTokens: spec.tokens.out[1] + 100,
    });
  }
}
calls.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

const entries: ReplayEntry[] = [];
for (const c of calls) {
  const spec = SPECS.find((s) => s.feature === c.feature)!;
  const requestHash = hashRequest(toRequest(c));
  if (rand() < 0.05) {
    const e = c.model.startsWith("gpt") ? ERRORS[3]! : pick(ERRORS.slice(0, 3));
    entries.push({ requestHash, error: { message: e.message, latencyMs: between(e.latency[0], e.latency[1]) } });
    continue;
  }
  const [lo, hi] = spec.latency[c.model]!;
  entries.push({
    requestHash,
    response: {
      text: `[recorded ${c.feature} output for ${c.model}]`,
      inputTokens: between(spec.tokens.in[0], spec.tokens.in[1]),
      outputTokens: between(spec.tokens.out[0], spec.tokens.out[1]),
      latencyMs: between(lo, hi),
      stopReason: "end_turn",
    },
  });
}

const replay: ReplayFile = {
  synthetic: true,
  note: "Synthetic recording generated by scripts/make-fixture.ts with a fixed seed. Token counts, latencies and errors are invented to resemble a week of traffic. Not measurements.",
  entries,
};

writeFileSync("data/workload.json", JSON.stringify({ synthetic: true, calls }, null, 2) + "\n");
writeFileSync("data/replay/workload.json", JSON.stringify(replay, null, 2) + "\n");
console.log(`wrote ${calls.length} workload calls and ${entries.length} replay entries (${entries.filter((e) => e.error).length} errors)`);
