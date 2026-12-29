#!/usr/bin/env jsh
const cli = require('sliccy:cli');
const fs = require('fs');
const path = require('path');
const host = require('./host.js');
const questions = require('./questions.js');

const P = { prefix: 'kev' };
const REPO = 'ai-ecoverse/kev.js';
const VARIANT = 'q8f32';
const MODELS = { '0.8b': 'kev-0.8b', '4b': 'kev-4b', '9b': 'kev-9b' };

const HELP = `
kev — typed decisions from a local Kev model

USAGE
  kev ask [name:type:instruction ...] [options]

  ask                  Score questions against a piece of text
                       "name:noul:Is this about billing?"
                       "name:choice:What tone?::calm|frustrated|angry"
                       "name:score:How urgent?::can wait|this week|today"
                       --state file|-     text to judge (default: stdin when piped)
                       --questions file   System One questions JSON, instead of positionals
                       --model 0.8b|4b|9b default 0.8b (4b is 4.7 GB, 9b is 8.8 GB)
                       --from path        weight directory (default: download ${VARIANT})
                       --date-facts       append day counts between absolute dates
                       --json             print the System One response

A question with spaces in the instruction is one quoted argument.
The first ask downloads the weights (860 MB for 0.8b) from huggingface.co into
$XDG_CACHE_HOME/decide-quickly (default ~/.cache/decide-quickly).
Nothing in the answer is free text: each question picks one of the options you gave it.
`.trim();

const say = (text) => console.error(`kev: ${text}`);

async function openModel({ dir, kind }) {
  const { loadKev } = await import('@ai-ecoverse/kev.js');
  say(`runtime ${kind}${host.hasWebGpu() ? '' : ' (no WebGPU here)'}`);
  return loadKev((file) => fs.promises.readFile(path.join(dir, file)), {
    ort: await host.loadOrt(kind),
    variant: VARIANT,
    executionProviders: kind === 'webgpu' ? ['webgpu', 'wasm'] : ['wasm'],
    readSync: host.readSync(dir),
    sessionOptions: { logSeverityLevel: 3 },
    cacheName: null,
    truncateStates: true,
  });
}

async function openBestModel(dir) {
  if (!host.hasWebGpu()) return openModel({ dir, kind: 'wasm' });
  try {
    return await openModel({ dir, kind: 'webgpu' });
  } catch (err) {
    say(`webgpu failed (${err.message}); retrying on wasm`);
    return openModel({ dir, kind: 'wasm' });
  }
}

async function cmdAsk(flags, positionals) {
  if (flags.questions && positionals.length > 0) {
    cli.die('pass questions as --questions or as positionals, not both', P);
  }
  const bundle = MODELS[flags.model ?? '0.8b'];
  if (!bundle) cli.die('--model must be 0.8b, 4b, or 9b', P);
  if (flags.questions === '-' && (flags.state ?? '-') === '-') {
    cli.die('--questions and --state cannot both read stdin', P);
  }
  const asked = flags.questions
    ? questions.parseQuestionsJson(await host.readArg(flags.questions))
    : questions.parseQuestionPositionals(positionals);
  if (Object.keys(asked).length === 0) {
    cli.die('give at least one question (see kev ask --help)', P);
  }
  const stateText = await host.readArg(flags.state);
  if (!stateText.trim()) cli.die('give the text to judge with --state, or pipe it', P);

  const { modelFiles } = await import('@ai-ecoverse/kev.js');
  const { dir } = await host.weights({
    repo: REPO,
    bundle,
    from: flags.from,
    filesOf: (manifest) => modelFiles(manifest, VARIANT),
    say,
  });
  const model = await openBestModel(dir);
  const response = await model.systemOne(
    { state: questions.parseStateText(stateText), questions: asked },
    { dateFacts: flags['date-facts'] === true }
  );
  if (response.truncated) say(`read only the first ${response.usage.state_tokens_used} tokens`);
  if (flags.json) cli.out(response);
  else process.stdout.write(questions.formatAnswers(response.answers));
}

async function main(argv) {
  const { flags, positional } = host.parseArgs(
    argv,
    ['state', 'questions', 'model', 'from'],
    ['json', 'date-facts', 'help']
  );
  const [command, ...rest] = positional;
  if (flags.help || !command || command === 'help') cli.help(HELP);
  if (command !== 'ask') cli.die(`unknown command: ${command}\nRun 'kev --help' for usage.`, P);
  await cmdAsk(flags, rest);
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  cli.die(err?.message || String(err), P);
}
