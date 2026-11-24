# Why it is built this way

The point of this repo is the record, not the report. Once every call produces one line with feature, model, tokens, latency, cost and error, every question in the README is a group-by. I spent the design effort on making that line unavoidable (the instrumentation layer writes it on success, on failure and nowhere else) and on making the store forgiving (a damaged line is counted, not fatal). The report code is deliberately plain.

## Tradeoffs I accepted

The budget guard is one call late. It checks the money already spent and allows the call that crosses the line. A pre-call estimate would need a tokenizer per provider and would still not know the output length. For a daily budget, being late by one call costs cents; for a hard cap you need a reservation step at a different layer, and the README says so.

Cost is computed from a price table in the repo, not from the provider's invoice. Prices change, and cached or batch pricing is not modelled. The number in the report is therefore "list price cost", which is the right number for comparing routing options and the wrong number for reconciling with finance.

Latency is whatever the provider client measured around its fetch. The instrumentation layer does not add queueing time in the caller's process, so a slow event loop would not show up. For this layer's purpose (comparing features and models) that is fine; for user facing latency you want a measurement at the edge.

The what-if repricing holds token counts constant. That is optimistic: a smaller model may need a longer system prompt or a retry. The README treats the projection as a ceiling and puts a quality check in front of the decision.

## What I would do differently with more time

Store a per-record `promptTemplate` tag next to the hash. Hashing the full request means the same template with different user content gets a different hash, so "top prompts" in production would be a list of one-offs. The fixture repeats prompts so the table is readable here; real traffic would need the caller to name the template.

Add a `runs/` rotation. One JSONL file grows forever. Rotating daily, with the report accepting a glob, is a small change and it is the first thing a real deployment would need.

Emit the record as an OpenTelemetry span attribute set too. The record is already the right shape. A team that has a tracing backend should be able to keep this layer's typing and budget guard and drop the file store.

The synthetic fixture came first because the repo was built without API keys. The README numbers now come from a live run, recorded and replayable. That run also found a bug: live mode stamped each record with the wall clock, so a run that took a few minutes was reported as one day and the monthly projection came out seven times too high. Both modes now use the workload's timestamps.
