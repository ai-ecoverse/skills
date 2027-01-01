# intent serve, the evals and intent-arm

## intent serve

`intent serve` keeps System 1 loaded and answers the `intent` calls of its user and, on SLICC, of that cone's scoops. slicc-jsh has no Unix sockets, so requests and answers are files, in a folder the server makes for itself, `/tmp/intent-serve-XXXXXX`, and removes when it stops:

| Path | Mode | What |
| --- | --- | --- |
| `serve.json` | 0640 | the heartbeat, written every 2 s and trusted for 8 s, or for 60 s until System 1 has loaded: loading held it up for 6 to 20 s on a fast Mac (2026-12-31) |
| `q/` | 2730 | requests: the group may add one, but not list them |
| `a/` | 2750 | answers, deleted after 5 minutes |
| `w/` | 0700 | the request being read |

**Who can use it.** SLICC runs every cone and every scoop as its own kernel user, and puts a scoop in its cone's group. A call uses a server only if its folder belongs to the same user, or to the user whose own group the caller was put in, and not everyone can write to it. So a cone's server works for its scoops.

**What a request may say** (`scripts/intent.js` `cleanRequest` and `cleanState`):

- intent fields only: intent, kind, ref, tab, sure, candidates, dryRun, full, timeout, json, model; refs and tabs by pattern, numbers by range, unknown fields refused;
- what the caller remembers from its last call: its tab, the refs it was shown. The server keeps none of that, so callers don't get each other's tab;
- never a playwright-cli command, a file or a shell string. `intent <playwright-cli command> …` runs in the caller's own process, with the caller's own rights.

The server moves a request into `w/` before it reads it and accepts only a regular file, so a link in `q/` leads nowhere.

**Who starts it.** The first call that needs System 1, if there is a real GPU, the weights are complete and the call has no option that a server would ignore (`--from`, `--require-gpu`, `--retrieve-budget`, `--log-dir`). It runs `intent serve --idle-minutes 15` detached and waits up to 20 s for the heartbeat. `starting` in the state folder keeps parallel calls from starting a second one. If no server comes up, the call loads System 1 itself.

`--local` makes a call do the work itself.

## Evals

`evals/tasks.json` compares SLICC's agent with and without this skill, on [`tools/skill-evals`](../../../tools/skill-evals). Without it, the agent has SLICC's own browser skill and `playwright-cli`. With it, the agent decides itself when to use `intent`; the report says how often it did.

- **Setup:** `intent pull` runs once, before the first run, and then System 1 answers one question with `--require-gpu`. If it can't, the job stops before it spends anything. Every run with the skill starts from a copy of that browser profile.
- **GPU:** the tasks need one, so CI runs them on `cloud-run-gpu`, one at a time.
- **On a PR:** nothing runs. No task here is both hard enough and cheap enough to be a default, see below.
- **On request:** all tasks. Name them in the workflow's `tasks` input, or locally with `--tasks`. The eight games, from the harness rounds in the README, take up to 30 minutes and can cost more than the usual $0.50 per run, so raise `run-cap` for them.

**Choosing a default task.** Run it without the skill first (`conditions: none`, or `--conditions none`). It becomes a default if the agent averages below 0.9 and six runs fit into $2. Don't choose by the scores with the skill. Averages without the skill on 2026-12-31, Sonnet 5.5 on SLICC 3.42.47:

| Task | Runs | Score | Cost per run |
| --- | --- | --- | --- |
| `filter-a-table` | 2 | 1.00 | $0.155 |
| `expense-claim` | 1 | 1.00 | $0.187 |
| `earthquake-search` | 1 | 1.00 | $0.153 |
| `loan-application` | 3 | 1.00 | $0.374 |
| `earthquake-reports` | 3 | 0.97 | $0.106 |
| `pizza-form` | 5 | 0.91 | $0.044 |
| `cheapest-flight` | 2 | 0.45 | $0.502 |

`cheapest-flight` is hard enough, but both runs ended at 15 minutes or $0.50.

**What to look for:** first whether the agent called `intent` at all. The report counts the calls. Without calls, a difference in score or cost isn't the skill's.

## intent-arm

`intent-arm` runs one goal with a scoop that browses through one tool, and records:

- the tool calls and the characters each put into context;
- each intent call's latency, split by phase (snapshot, page evals, screenshot, System 1, action, settling), and outcome.

Run it in an agent's bash, because SLICC's `agent` command starts the scoop. The scoop is told its commands, but SLICC doesn't enforce them. So result.json counts the scripts that drive the browser around the tool (`bypass`, with `bypassFiles`) and the browser commands typed bare (`barePlaywright`). `agent` reports no tokens or cost; they are in SLICC's own Spend.

Its files are in `~/.local/state/intent/arm/<run>/`: result.json, transcript.md, calls.jsonl, answer.txt, judge.json, the final snapshot and screenshot, and `decisions/` (what System 1 saw and chose on every call, redacted and capped, as training data). calls.jsonl has the stated intents. The playwright-cli commands that ran through intent are in the transcript only.

For a benchmark whose tasks name their site in words, `intent-arm` runs without `--url`: no page is open, the scoop opens the site itself, and the run id ends in `-run`.

- `--goal-file PATH` keeps the task off the command line.
- `--private` prints only the run id and the numbers; the files hold task text and page content, and an error goes to `~/.local/state/intent/arm/last-error.txt`.
- `answer.txt` holds the scoop's answer in full (result.json keeps 500 characters of it).
- `--toolset full` lets the scoop use every command except `playwright-cli`, `playwright` and `puppeteer`. Their commands go through `intent <command> … --intent "<what and why>"`, and the prompt says so up front.
- `--model <provider/model>` and `--thinking <level>` are the scoop's; without them it uses the caller's.

The BU Bench V2.1 runs in the README used `intent-arm --tool intent --toolset full` in the shipped configuration, on SLICC 6 (they passed `--retrieve budget`, which was not yet the default; intent-arm still accepts it).
