# llm-observability

## What this is

A thin layer that records every model call your product makes (which feature made it, which model, how long it took, how many tokens, what it cost, whether it failed) to an append-only JSONL file, and a report that turns that file into spend, latency and error tables you can act on. It also includes a per-feature daily budget guard that returns a typed `BudgetExceeded` result instead of letting a runaway loop spend the month's money before lunch.

## The problem it solves

An LLM call is the first line item in most products where cost is decided per request by user input. A summarize endpoint that costs $0.003 on a two page document costs $0.03 on a twenty page one, and nobody notices until the invoice arrives. The provider dashboard shows one number per API key. It cannot tell you that "extract" is 34% of spend, that one prompt template accounts for a tenth of it, or that "classify" is running on the most expensive model to produce three token answers.

The questions a team actually asks are per feature: what does each feature cost, is it getting slower, is it failing, and which prompts are the expensive ones. Answering them needs one record per call tagged with the feature name. That is all this layer does. Once the records exist, the cost decisions (move a feature to a cheaper model, cap a feature's daily spend, shorten a prompt) become arithmetic on a table instead of guesswork.

## How it works

```
product code
   |
   |  llm.call("classify", request)
   v
instrument.ts ----> budget.ts     check(feature, day) -> ok | BudgetExceeded
   |                                (blocked calls never reach the provider)
   |  provider call via ChatClient (anthropic.ts, openai.ts, or replay.ts)
   |
   |  one CallRecord per call, success or failure
   v
store.ts  ---- runs/calls.jsonl (append-only, one JSON object per line)
   |
   |  readAll(): parses every line, skips and counts damaged ones
   v
aggregate.ts -> report.ts -> plain text tables      whatif.ts -> repriced tables
```

Stage by stage:

1. `src/instrument.ts` wraps any `ChatClient`. `call(feature, request)` asks the budget guard, makes the call, and writes one `CallRecord` whatever happens. A thrown provider error becomes a record with `error` set, the measured latency, and zero tokens and cost. The result is a discriminated union: `ok`, `error`, or `budget_exceeded`. Nothing throws past this layer.
2. `src/budget.ts` keeps spend per feature per UTC day. `check()` returns `BudgetExceeded` once the day's spend is at or over the limit. The guard is pure accounting; it can be seeded from the store on restart with `load()`.
3. `src/store.ts` appends records as JSONL and reads them back. A line that does not parse, or parses to something that is not a record, is skipped and its line number reported. The report never crashes because a process died mid-write.
4. `src/hash.ts` hashes the model, system text and messages into a 12 character id. The store holds that hash and a 40 character preview of the last user message, never the full prompt.
5. `src/pricing.ts` holds list prices per million tokens. `costUsd(model, in, out)` is the only place cost is computed.
6. `src/aggregate.ts` groups records: spend by feature and model, latency percentiles by feature (`src/percentile.ts`, nearest rank), error rate by feature, top prompts by spend. `src/report.ts` renders those as text tables (`src/table.ts`).
7. `src/whatif.ts` reprices the same records under a routing change and projects a monthly saving from the observed day count.
8. `src/providers/` has the raw `fetch` clients for Anthropic and OpenAI, plus `replay.ts`, which serves recorded responses keyed by request hash and re-throws recorded errors.

Scripts: `scripts/measure.ts` replays the workload and prints everything below. `scripts/report.ts` prints the dashboard for any JSONL store. `scripts/demo.ts` runs six calls through a fake client and shows the trace. `scripts/make-fixture.ts` regenerates the synthetic workload.

There is no web UI. The consumers of this report are an engineer at a terminal and a weekly message to a channel. A text table pastes into both, diffs in a pull request, and needs no server. When the report needs charts and drill down, the JSONL file loads into DuckDB or a spreadsheet in one line.

## Results


Model note: the numbers below were measured with claude-sonnet-4-5 and claude-haiku-4-5 (and gpt-4o-mini where shown) before Anthropic retired the 4.5 models on November 30, 2026. The code now defaults to claude-sonnet-5-5 and claude-haiku-5-5 at their current list prices, so a fresh `npm run measure` will produce different cost figures. These tables stay until it is re-run.

Live, 2026-11-19. The workload is 120 calls from `data/workload.json`, spread over a simulated week (2026-09-01 to 2026-09-07), sent to the real Anthropic and OpenAI APIs. Responses, token counts and latencies were recorded to `data/replay/workload.live.json`. The block below is `npm run measure` replaying that recording, unedited; a live run prints the same tables with `Mode: live` at the top.

```
Mode: replay
Source: data/replay/workload.live.json (live responses; Recorded live on 2026-11-19T20:16:29.783Z)
Store: runs/calls.jsonl (truncated at start)
Date: 2026-11-20

Replayed 120 calls: 120 ok, 0 errors, 0 blocked by budget

== LLM call report (replay) ==
Calls: 120   Errors: 0 (0.0%)   Spend: $0.1587   Tokens in/out: 5,421/11,001
Window: 2026-09-01 to 2026-09-07 (7 days)

-- Spend per feature --
feature    calls  errors  tokens in  tokens out    spend  share
---------  -----  ------  ---------  ----------  -------  -----
extract       30       0      1,455       3,888  $0.0627  39.5%
summarize     20       0        943       2,959  $0.0472  29.7%
chat          30       0      1,184       3,994  $0.0420  26.4%
classify      40       0      1,839         160  $0.0069   4.3%

-- Spend per model --
model              calls  errors  tokens in  tokens out    spend  share
-----------------  -----  ------  ---------  ----------  -------  -----
claude-sonnet-4-5     97       0      4,445       9,597  $0.1573  99.1%
gpt-4o-mini           15       0        604       1,372  $0.0009   0.6%
claude-haiku-4-5       8       0        372          32  $0.0005   0.3%

-- Latency per feature (all calls, including errors) --
feature    calls      p50      p95      p99      max
---------  -----  -------  -------  -------  -------
chat          30  1945 ms  7164 ms  7216 ms  7216 ms
summarize     20  4389 ms  6041 ms  7269 ms  7269 ms
extract       30  2226 ms  4096 ms  4125 ms  4125 ms
classify      40   936 ms  1173 ms  1224 ms  1224 ms

-- Error rate per feature --
feature    calls  errors  error rate
---------  -----  ------  ----------
classify      40       0        0.0%
summarize     20       0        0.0%
extract       30       0        0.0%
chat          30       0        0.0%

-- Top 5 prompts by spend --
prompt hash   feature    model              calls  avg in    spend  preview
------------  ---------  -----------------  -----  ------  -------  ----------------------------------------
d7d8b743efa8  extract    claude-sonnet-4-5      9      48  $0.0311  Record: Meeting notes 09-03: decided ...
c88f3d57b423  summarize  claude-sonnet-4-5      4      47  $0.0121  Document: Design doc: moving the inge...
960051b52d0f  chat       claude-sonnet-4-5      3      42  $0.0120  What does error E2201 mean and how do...
a016b3933c63  extract    claude-sonnet-4-5      3      56  $0.0086  Record: Lab report: sample 44-B, pH 7...
0311a3b157c9  summarize  claude-sonnet-4-5      3      57  $0.0071  Document: Q3 platform incident review...

Daily budgets on 2026-09-07:
feature    budget/day    spent  state
---------  ----------  -------  ---------
summarize       $0.25  $0.0065  2.6% used
classify        $0.10  $0.0009  0.9% used
extract         $0.25  $0.0106  4.2% used
chat            $0.10  $0.0069  6.9% used

== What if: route classify and extract to claude-haiku-4-5 ==
Routing change: classify: claude-sonnet-4-5 -> claude-haiku-4-5; extract: claude-sonnet-4-5 -> claude-haiku-4-5

feature    moved calls  current  projected   saving
---------  -----------  -------  ---------  -------
extract             30  $0.0627    $0.0209  $0.0418
classify            32  $0.0069    $0.0026  $0.0042
summarize            0  $0.0472    $0.0472  $0.0000
chat                 0  $0.0420    $0.0420  $0.0000

Total: $0.1587 -> $0.1127, saving $0.0460 (29.0%) over 7 days
Projected monthly saving (saving / days * 30, tokens held constant): $0.20
```

Reading it: the prompts are one or two sentences each, so input is cheap and output carries the bill. The run used 11,001 output tokens against 5,421 input, and on claude-sonnet-4-5 an output token costs five times an input token. One model carries 99.1% of spend. The what-if saves 29.0%, almost all of it from `extract`. `classify` averages 4 output tokens per call and is only 4.3% of spend, so moving it saves $0.0042 a week. No call failed or timed out in this run, so the latency tail is the models' own: `chat` has a 1.9 second median and a 7.2 second p95.

`npm run demo` runs the same layer on six calls through a fake client. Its output, unedited:

```
== Trace ==
summarize claude-sonnet-4-5  ok      860 ms  460/120 tok  $0.0032  hash 885cd6c696c1
classify  claude-sonnet-4-5  ok      820 ms  420/120 tok  $0.0031  hash 07442751b704
extract   claude-sonnet-4-5  ERROR   31 ms  0/0 tok  $0.0000  anthropic 529: overloaded_error
chat      claude-sonnet-4-5  ok      1040 ms  640/120 tok  $0.0037  hash 9baf07a929e5
chat      claude-sonnet-4-5  ok      1008 ms  608/120 tok  $0.0036  hash a05caf59f771
chat      claude-sonnet-4-5  BLOCKED BudgetExceeded: chat spent $0.0073 of $0.0070 on 2026-09-11; call not made

Store lines: 6 (last one truncated on purpose)

== Demo report ==
Calls: 5   Errors: 1 (20.0%)   Spend: $0.0136   Tokens in/out: 2,128/480
Window: 2026-09-11 to 2026-09-11 (1 day)
Skipped 1 malformed line: 6
```

(The demo's spend tables follow and are omitted here.)

### A real cost decision

The what-if table is the start of a decision, not the end of one. This is the template for deciding whether to move a feature from claude-sonnet-4-5 to claude-haiku-4-5, written so you can drop in production numbers. Every number quoted below comes from the live run above.

Step 1. Is it worth looking at? Read the `share` column of "Spend per feature". Anything under 5% of spend is not worth a routing change and its quality risk; spend the time on the top row instead. Here `extract` is 39.5% and `classify` is 4.3%, so by this rule `classify` is not worth moving at this workload's mix, even though step 2 makes it look like the obvious candidate.

Step 2. Is the feature a candidate? Read `tokens out` divided by `calls`. Short, structured outputs (labels, JSON with known fields, yes/no) are where smaller models are closest to the large ones. `classify` averages 4 output tokens per call and `extract` about 130; `summarize` at about 150 with open ended prose is a weaker candidate, and `chat` is the one you move last.

Step 3. What is the saving? Read the what-if `saving` column and the monthly projection. The projection assumes token counts stay the same. In practice a smaller model on `extract` may need a retry or a longer instruction, so treat it as a ceiling. Here: $0.0418 per week on `extract`, $0.0042 on `classify`, $0.20 per month total. At production volume the same 29.0% applies to whatever your monthly number is, and that percentage is the number to put in the ticket.

Step 4. Set the threshold before running the quality check. Decide the minimum acceptable quality delta in advance, for example: the swap ships if haiku matches sonnet's label on at least 97% of a 200 ticket sample for `classify`, or if field level exact match on `extract` drops by no more than 2 points against the golden set. Write the threshold down first so the result cannot move it.

Step 5. Run the quality check. Take a sample of real prompts for the feature (the `prompt hash` column tells you which templates carry the spend; sample by hash so the expensive ones are covered), run both models, and score against labels or against the current model's output. Ship the routing change only if the threshold from step 4 holds.

Step 6. After the change, read the same report a week later. `error rate` and `p95` for the moved feature should be flat or better (haiku is faster). If spend fell less than projected, `tokens out` per call is the first column to check.

## Design decisions

1. One record per call, written before the result is returned, including failures. The obvious option is to record only successes and log errors elsewhere. Then the report's error rate comes from a different system with different sampling, and the two never reconcile. A 30 second timeout becomes a record with `error` set and `costUsd: 0`, so it appears in the p99 column where it belongs.
2. Budget exhaustion is a return value, not an exception. `call()` returns `{ kind: "budget_exceeded", budget }` and the compiler makes the caller handle it. A thrown error would be caught by whatever generic handler sits above and shown to the user as "something went wrong"; a typed result lets the product degrade on purpose (queue it, use a cached answer, show a clear message).
3. The guard checks spend before the call and adds after it, so the call that crosses the line is allowed and the next one is not. The stricter alternative, estimating tokens before every call, needs a tokenizer per provider and still guesses the output length. Being one call late on a daily budget is a cost of a few cents; being wrong about the estimate on every call is a source of bugs.
4. The store holds a prompt hash and a 40 character preview, never the prompt. An observability log is copied to laptops, pasted into tickets and kept for months. Full prompts contain user data. The hash is enough to group spend by template, and `previewWidth: 0` turns even the preview off.
5. Nearest rank percentiles instead of interpolation. p95 is then always a latency that really occurred, which is what you want when explaining a number to someone else, and the math is testable against values computed by hand.

## When not to use this

- You already run OpenTelemetry. Emit the same fields as span attributes and let your existing backend do the tables; do not stand up a second store.
- Call volume is high enough that a single JSONL file is the bottleneck (rough line: over a few million records, or more than one writer process). At that point ship the records to your log pipeline or a columnar store and keep only the aggregation code.
- You need a hard budget, where a feature must never spend one cent over the limit. This guard is one call late by design. Add a pre-call token estimate and a reservation step, or enforce the limit at the provider's key level.
- You need quality signals (was the answer good). This layer records cost, latency and failure only. Pair it with an eval harness; do not bolt scoring onto the call record.
- Budget resets by UTC day are wrong for you. The guard keys on the record timestamp's UTC date; a different period means a different `dayKey`.

## Running it

Node 22.18 or later. No install needed to run tests, the demo, or the replay measure.

```
npm test               # 27 tests, offline, no keys
npm run demo           # six calls through a fake client, trace plus report
npm run measure        # replays 120 calls, prints the dashboard and the what-if table
npm run report         # dashboard for runs/calls.jsonl (or: node scripts/report.ts path.jsonl --top 10)
npm run typecheck      # needs npm install for typescript and @types/node
```

Env vars (see `.env.example`): `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` switch `npm run measure` to live mode and record a fresh replay file. `LLM_OBS_STORE` overrides the store path. Nothing else reads the environment.

Using it in your own code:

```ts
import { instrument } from "./src/instrument.ts";
import { BudgetGuard } from "./src/budget.ts";
import { fileStore } from "./src/store.ts";
import { anthropicClient } from "./src/providers/anthropic.ts";

const llm = instrument({
  client: anthropicClient(process.env.ANTHROPIC_API_KEY!),
  store: fileStore("runs/calls.jsonl"),
  guard: new BudgetGuard({ classify: 5.0, chat: 20.0 }), // USD per UTC day
});

const result = await llm.call("classify", { model: "claude-haiku-4-5", messages: [{ role: "user", content: ticket }] });
if (result.kind === "budget_exceeded") return fallbackLabel(ticket);
if (result.kind === "error") return retryLater(result.error);
return result.response.text;
```

## Cost

A live `npm run measure` makes 120 calls. From the token counts of the 2026-11-19 run and list prices as of 2026-09 (they change; edit `src/pricing.ts`):

```
claude-sonnet-4-5:  4,445 in * $3.00/M = $0.0133   9,597 out * $15.00/M = $0.1440   -> $0.1573
gpt-4o-mini:          604 in * $0.15/M = $0.0001   1,372 out * $0.60/M  = $0.0008   -> $0.0009
claude-haiku-4-5:     372 in * $1.00/M = $0.0004      32 out * $5.00/M  = $0.0002   -> $0.0005
total                                                                                 $0.1587
```

Output tokens are 91% of that bill. Tests and the demo cost nothing; they never call a provider.
