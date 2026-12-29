#!/usr/bin/env jsh
const cli = require('sliccy:cli');
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const host = require('./host.js');
const elements = require('./elements.js');
const commands = require('./commands.js');

const P = { prefix: 'cua-s1' };
const REPO = 'ai-ecoverse/cua-s1.js';
const BUNDLE = 'cua-s1-forms';

const HELP = `
cua-s1 — form decisions from the cua-s1-forms model

USAGE
  cua-s1 elements --snapshot file
  cua-s1 plan [--snapshot file | --elements file] [--document file]
  cua-s1 commands --plan file --tab <id>
  cua-s1 ref <role> <label> [--snapshot file]

  elements              Map a playwright-cli snapshot to Edit / CheckBox / Button JSON
                        --snapshot file|-
  plan                  Score the form. Prints the plan; does not touch the page
                        --snapshot file|-     snapshot text (title + fields)
                        --elements file|-     JSON from \`cua-s1 elements\` instead
                        --document file|-     Label: value lines (default: stdin when piped)
                        --title text          overrides the snapshot's Page Title
                        --min-confidence 0.5  drop weaker decisions (default 0.5)
                        --allow-submit        keep one Submit click (off unless you pass this)
                        --from path           weight directory (default: download, 3 MB)
                        --json                print the plan as JSON for \`commands\`
  commands              Print one shell line per action of the plan. Each takes a snapshot,
                        finds the field again with \`cua-s1 ref\`, and acts on it
                        --plan file|-
                        --tab <targetId>
                        --json                print the lines as a JSON array
  ref <role> <label>    Print a field's ref in a fresh snapshot, or fail if the page changed
                        --snapshot file|-     default: stdin
                        --nth 2/3             the second of three fields with that label
                        --json                print { "ref": … }

Take the snapshot from playwright-cli's stdout, which has the page title. Selects and
radios are left out. The first plan downloads the graph from huggingface.co into
$XDG_CACHE_HOME/decide-quickly (default ~/.cache/decide-quickly).
`.trim();

const say = (text) => console.error(`cua-s1: ${text}`);

function confidenceOf(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    cli.die('--min-confidence must be between 0 and 1', P);
  }
  return parsed;
}

async function formFromFlags(flags) {
  if (flags.snapshot && flags.elements) cli.die('pass --snapshot or --elements, not both', P);
  if (!flags.snapshot && !flags.elements) cli.die('pass --snapshot or --elements', P);
  const text = await host.readArg(flags.snapshot || flags.elements);
  const form = flags.snapshot ? elements.elementsFromSnapshot(text) : JSON.parse(text);
  return { title: flags.title || form.title || '', elements: form.elements || [] };
}

const graphOf = (manifest) => manifest.shared_options || manifest;

async function openModel(from) {
  const { CuaS1 } = await import('@ai-ecoverse/cua-s1.js');
  const { dir, manifest } = await host.weights({
    repo: REPO,
    bundle: BUNDLE,
    from,
    filesOf: (m) => [{ path: graphOf(m).model, bytes: graphOf(m).bytes }],
    say,
  });
  const graph = graphOf(manifest);
  const bytes = await fs.promises.readFile(path.join(dir, graph.model));
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== graph.sha256) {
    throw new Error(`${path.join(dir, graph.model)} does not match its manifest: delete ${dir}`);
  }
  const ort = await host.loadOrt('wasm');
  const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
    logSeverityLevel: 3,
  });
  return new CuaS1({ ort, session, manifest, sharedOptions: graph !== manifest });
}

async function cmdElements(flags) {
  if (!flags.snapshot) cli.die('--snapshot is required', P);
  cli.out(elements.elementsFromSnapshot(await host.readArg(flags.snapshot)));
}

async function cmdPlan(flags) {
  const minConfidence = confidenceOf(flags['min-confidence'] ?? 0.5);
  const allowSubmit = flags['allow-submit'] === true;
  const inputs = [flags.snapshot || flags.elements, flags.document ?? '-'];
  if (inputs.every((input) => input === '-')) {
    cli.die('the form and the document cannot both come from stdin', P);
  }
  const form = await formFromFlags(flags);
  if (form.elements.length === 0) {
    cli.die('the snapshot has no text fields, checkboxes, or buttons', P);
  }
  const document = await host.readArg(flags.document);
  if (!document.trim()) cli.die('give the document with --document, or pipe it', P);
  const model = await openModel(flags.from);
  const { extractEntities } = await import('@ai-ecoverse/cua-s1.js');
  const entities = extractEntities(document);
  const result = await model.plan(form.title, form.elements, entities, {
    minConfidence,
    allowSubmit,
  });
  const plan = {
    title: form.title,
    minConfidence,
    allowSubmit,
    entities,
    decisions: result.decisions.map(commands.flattenDecision),
    actions: result.actions.map(commands.flattenDecision),
  };
  if (flags.json) cli.out(plan);
  else process.stdout.write(commands.formatPlan(plan));
}

async function cmdCommands(flags) {
  if (!flags.plan) cli.die('--plan is required', P);
  if (!flags.tab) cli.die('--tab is required', P);
  const plan = commands.parsePrintedPlan(await host.readArg(flags.plan));
  const lines = commands.planToPlaywrightLines(plan, flags.tab);
  if (flags.json) cli.out(lines);
  else if (lines.length) cli.out(lines.join('\n'));
}

async function cmdRef(flags, [role, label]) {
  const [, nth, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(flags.nth ?? '1/1') || [];
  if (label === undefined || !nth || Number(nth) > Number(of)) {
    cli.die('usage: cua-s1 ref <role> <label> [--snapshot file] [--nth 2/3]', P);
  }
  const form = elements.elementsFromSnapshot(await host.readArg(flags.snapshot));
  const ref = elements.findRef(form, role, label, { nth: Number(nth), of: Number(of) });
  cli.out(flags.json ? { ref } : ref);
}

const COMMANDS = {
  elements: [cmdElements, ['snapshot'], ['json']],
  plan: [
    cmdPlan,
    ['snapshot', 'elements', 'document', 'title', 'min-confidence', 'from'],
    ['allow-submit', 'json'],
  ],
  commands: [cmdCommands, ['plan', 'tab'], ['json']],
  ref: [cmdRef, ['snapshot', 'nth'], ['json'], 2],
};

async function main([command, ...argv]) {
  if (!command || ['help', '--help', '-h'].includes(command)) cli.help(HELP);
  if (!Object.hasOwn(COMMANDS, command)) {
    cli.die(`unknown command: ${command}\nRun 'cua-s1 --help' for usage.`, P);
  }
  const [run, valued, switches, operands = 0] = COMMANDS[command];
  const { flags, positional } = host.parseArgs(argv, valued, [...switches, 'help']);
  if (flags.help) cli.help(HELP);
  if (positional.length > operands) {
    cli.die(`unexpected argument: ${positional[operands]}`, P);
  }
  await run(flags, positional);
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  cli.die(err?.message || String(err), P);
}
