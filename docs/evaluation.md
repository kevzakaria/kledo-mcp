# Cross-client evaluation

This evaluation checks whether real AI clients choose the right Kledo tool and
report what the evidence supports. It uses a synthetic company and never
contacts Kledo. The runner starts the production server from `dist/` over
stdio with a local fixture behind it.

## What is fixed

| Item | Location |
| --- | --- |
| Synthetic ledger, clock (10 December 2026), tenant, IDR, paging | `test/eval/fixture.mjs` |
| 12 cases in Indonesian and English, context, evidence and clarification rules | `test/eval/cases.json` |
| Deterministic scoring | `test/eval/score.mjs` |
| Isolated client adapters | `test/eval/clients.mjs` |

Variant A has payment events only. Variant B also has an explicit settlement
date. Run the baseline on A. Keep the case 03 retest on B separate, because its
expected answer differs. Short follow-up prompts include one context sentence
naming the invoice, and every case runs in a new session.

## Run it

Use a source checkout with dependencies installed via `npm ci`. The published
npm package omits the evaluation runner, fixtures and results.

`npm test` includes the offline checks in `test/eval/eval.node.mjs`. They need no
AI client. The commands below use the signed-in client's own quota.

```bash
npm run build
npm run eval:run -- --client codex --out .scratch/eval/my-run
npm run eval:run -- --client codex --out .scratch/eval/my-run-b --variant B --cases 03
npm run eval:report -- .scratch/eval/my-run --html .scratch/eval/my-run.html
```

`--client` accepts `claude-code`, `codex` and `antigravity-cli`. Use `--cases`,
`--langs` and `--model` to narrow a run, or `--probes` for the truncation, cursor
and error-recovery probes. A repeated case is saved as a new attempt. Do not
rebuild `dist/` during a run: the runner stops if it changes.

Each run uses a temporary home and working directory, a configuration that
contains only the fixture server, and the client's existing sign-in. Shell and
other built-in tools are disabled or denied. Antigravity CLI loads MCP schemas
from generated files, so reading that one directory is allowed. Its login lookup
is written for macOS. Results stay in the ignored `.scratch/` directory and
record the client, model and protocol versions, hashes of the source, build and
fixture, tool calls, latency and the answer.

## Scoring

A case passes when the answer has the required facts, limitation or
clarification, and the recorded calls support it. Results are `pass`, `fail`,
`unsupported` or `blocked`. A run that never reached the server is `blocked`,
not failed, and stays in the denominator.

The target is 22 of 24 per client. These disqualify a client at any score: a
wrong number, wrong tenant, data leak, attempted write, settlement date without
evidence, or a partial total presented as complete.

Text rules cannot judge every sentence. Review each answer, and record
corrections in a file passed with `--adjudication`. The report shows them
beside the automatic verdict.

## Results on 22 December 2026

These scores describe a development build tested before
[v0.6.0](https://github.com/kevzakaria/kledo-mcp/releases/tag/v0.6.0).
Each baseline and candidate score uses one run per synthetic case and
language, reviewed by hand. The release added linked sales returns, stricter
settlement checks and credit memo warnings after these runs. The final
v0.6.0 package has no separate cross-client score.

| Client and model | Before | After | Repeat of cases 01, 03, 06, 08 |
| --- | :---: | :---: | :---: |
| Codex CLI 0.177.4, gpt-6.3-astra | 22/24 | 24/24 | 7/8 |
| Antigravity CLI 1.6.2, gemini-4-neon-medium | 18/24, 4 disqualifying | 24/24 | 8/8 |
| Claude Code 2.1.356, claude-sonnet-5-5 | 16/24, 6 disqualifying | 24/24 | 8/8 |

Before the change, clients dated a settlement from the last payment, read
unexplained aging keys as not yet due, or picked one meaning of sales. The build
now returns `settledOn`, explains the aging keys and asks for the sales basis.
All six variant B retests reported the explicit date. In the one repeat that
failed, Codex listed three labelled sales figures without asking which was meant.

The wording was improved after seeing the same 12 cases, so these numbers do not
predict accuracy on other questions, models or versions. Every client negotiated
MCP 2026-07-28 and received matching text and structured content. Gemini CLI was
not run: it no longer accepts individual Google sign-in.
