---
name: decide-quickly
description: >
  Classify, categorize, label, triage, score, and rate short text such as
  support tickets, emails, chat messages, or page text with the local `kev ask`
  model, and plan how to fill an accessibility-snapshotted web form from an
  intake document with `cua-s1` (fill, check, click, or skip per field). Use
  when classifying or labelling text, triaging a ticket, rating urgency or
  tone, answering a yes or no question about a text, or mapping a document's
  `Label: value` lines onto form fields. Not a general browser automation
  tool: neither command clicks or submits on its own; it prints a judgment or
  playwright-cli lines that the caller reviews and runs.
allowed-tools: bash
---

# decide-quickly

Two commands. `kev` classifies and rates text. `cua-s1` plans a web form fill. Neither one clicks until you run the lines it prints.

## When to use which

- Classify, score, or rate text (billing or not, which tone, how urgent): `kev ask`.
- Fill a web form from a document: snapshot, `cua-s1 plan`, read the plan, then `cua-s1 commands`.

## Install (SLICC 7)

This skill is an npm package: `package.json` `bin` maps `kev` and `cua-s1` to the
`#!/usr/bin/env jsh` scripts in `scripts/`. Its dependencies are `@ai-ecoverse/kev.js`,
`@ai-ecoverse/cua-s1.js` and `onnxruntime-web`, pinned exactly (about 160 MB installed).

```sh
cd /opt/user && pnpm add <this skill's folder>
command -v kev cua-s1
```

## First run

The first `kev ask` downloads its model from huggingface.co (860 MB for the default size), and
the first `cua-s1 plan` a 3 MB graph, into `$XDG_CACHE_HOME/decide-quickly` (default
`~/.cache/decide-quickly`). Give the first `kev ask` a long timeout, or run it in the
background: stopped halfway, it keeps the files it has. Sizes and stale-weight recovery:
[references/setup.md](references/setup.md).

Every command takes `--json` and exits 1 when it fails. `--json`, `--date-facts`, and
`--allow-submit` are switches: a question or path written after one of them stays an argument.

## kev ask

One forward pass scores every question. The answer is always one of the options you supplied. WebGPU is used when the browser offers it. A failed WebGPU session is retried on WASM, which is slower and has room only for the 0.8b size.

Quote a question that contains spaces.

```bash
cat ticket.txt | kev ask \
  "billing:noul:Is this about billing?" \
  "tone:choice:What tone?::calm|frustrated|angry" \
  "urgency:score:How urgent?::can wait|this week|today"
```

```bash
kev ask --json --state ticket.txt --questions questions.json
```

`questions.json` maps a name to a question:

```json
{
  "billing": { "type": "noul", "instructions": "Is this about billing?" },
  "tone": { "type": "choice", "instructions": "What tone?", "criteria": { "calm": "polite, no complaint", "angry": "insults or threats" } },
  "urgency": { "type": "score", "instructions": "How urgent?", "criteria": ["can wait", "this week", "today"] }
}
```

Choice `criteria` maps each option to what it means. Score `criteria` lists the options low to high.

Stdout is the name, the answer, and a probability, separated by tabs. For a score question the answer is the most likely option, and the number is a confidence measured around that same option. `--json` prints the System One response. `--date-facts` adds day counts between absolute dates.

`--model 0.8b` (default), `4b`, or `9b` picks the size. `--from` uses a directory you already have (one with a `manifest.json`) and skips the download. A text over 65,536 tokens is cut to that length, and stderr says so.

## cua-s1 plan

The form model runs on WASM. For each field it chooses fill, check, click, or skip. It does not invent text.

```bash
d=$(mktemp -d)
playwright-cli snapshot --tab=E9A3F > "$d/form.txt"
cua-s1 plan --snapshot "$d/form.txt" --document intake.txt --json > "$d/plan.json"
```

Take the snapshot from stdout: a file written with `--filename` lacks the page title, which the model reads.

`elements` lists the Edit, CheckBox, and Button fields. Links, radios, and selects are left out.

```bash
cua-s1 elements --snapshot "$d/form.txt"
```

The document is one `Label: value` pair per line, such as `Tel: (503) 555-0142`. `--title` overrides the page title. `--min-confidence` defaults to 0.5. `--from` uses a weight directory you already have and skips the download.

## Check the plan, then apply it

Do this before any line from `commands` is run. `--allow-submit` is the only way a click is kept, and it is off unless you pass it.

1. Plan without `--allow-submit`.
2. Read the plan. Each fill must name a field from the snapshot and a value from the document. Each check must name a checkbox you meant to tick.
3. If a row is wrong, fix the document line or raise `--min-confidence`. Plan again. Read the new plan. Repeat until the fills and checks match the document.
4. Run `cua-s1 commands --plan "$d/plan.json" --tab E9A3F`. It only prints one shell line per action. Run those lines yourself, for example with `bash -e`.
5. Snapshot again. If the page does not show what you applied, fix the document and go back to step 1.
6. Pass `--allow-submit` only after step 5 looks right, and only when a button labelled Submit or Submit Form should be clicked. Plan again, read the plan, then run the printed click. Snapshot once more. If the click did not land, stop and plan again. Do not click twice.

A printed line looks like this:

```bash
ref=$(playwright-cli snapshot --tab=E9A3F | cua-s1 ref -- Edit 'Phone number') && playwright-cli fill --tab=E9A3F -- "$ref" '(503) 555-0142'
```

Every `playwright-cli` action ends the snapshot it used, and refs are numbered anew in the next one, so a ref from the plan can point at another field. `cua-s1 ref` finds the field by its role and label in a fresh snapshot. It fails, and nothing is filled, when the page no longer has the same number of fields with that label: plan again.
