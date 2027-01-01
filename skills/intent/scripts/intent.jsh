#!/usr/bin/env jsh
// intent — one browser step, stated as an intent: a playwright-cli overlay
// that returns a small result instead of a snapshot.
//   classify:  ACT, RETRIEVE, VERIFY, WAIT_FOR or NAVIGATE (intent.js)
//   filter:    the page's controls or text, ranked by the intent's words;
//              the top few go to System 1 (kev-4b-vision, local) as one
//              choice question
//   act/reply: act when System 1 is sure, else return the candidates
// The engine is intent-core.js. `intent serve` runs it as a server that keeps
// System 1 loaded, for its user and, on SLICC, for a cone's scoops (spool.js).

const browser = require('sliccy:browser');
const cli = require('sliccy:cli');
const fs = require('fs');
const exec = require('sliccy:exec');
const lib = require('./intent.js');
const { createIntent, WAIT_DEFAULT_S } = require('./intent-core.js');
const kevRuntime = require('./kev/kev-runtime.js');

const HELP = `
intent — one browser step, stated as an intent

USAGE
  intent --intent "<what you want>" [--tab ID] [flags]
  intent pull                   once: kev-4b-vision's weights (5.4 GB; resumes)
  intent pull --from URL        fetch another kev bundle by URL into the cache
  intent serve [--from DIR|URL] keep System 1 loaded: every intent call of this
                                user, and of a cone's scoops, then goes to it.
                                On a GPU, the first call that needs System 1
                                starts one, which stops after 15 idle minutes
  intent <playwright-cli command> [args] --intent "<what and why>"
                                run that command as it is, with its intent stated

INTENTS (one per call; the kind is read from the words, --kind overrides)
  NAVIGATE  "open https://news.ycombinator.com", "go back", "reload"
  ACT       "click the Search button", "fill the name field with \\"Ada Lovelace\\"",
            "select \\"Medium\\" from the size dropdown", "check the terms box",
            "press Enter", "scroll down", "close the cookie banner"
  RETRIEVE  "what is the total price?", "read the error message"
  VERIFY    "is the cart empty?", "verify the order was placed"
  WAIT_FOR  "wait until the results load"
  Quote text to type or an option to select: type "Berlin" into Where from.

WRITING INTENTS (specific intents act at once; vague ones come back as ?)
  - Name the control by the words on it, quoted when it has several:
    click "Buy and Eat", not "buy the food".
  - Say which one when a label repeats: its row or neighbour (the "BUY" button
    in the Cocaine row) or its place (the first result, the top story's
    comments link).
  - One action per call. Text to type goes in quotes: type "Ada Lovelace"
    into the customer name field.
  - On a ? answer, pass the right ref (--ref e41) instead of rewording.
  - To find one control among many: "list the links about drugs"; to read
    several values: "list the rows that mention calories"; for one value,
    ask a question ("what is the total price?").
  - A ref from an earlier result (e12) still works after the page changes.

FLAGS
  --intent TEXT      required: what you want, in words
  --tab ID           the tab (default: the one the last call used; NAVIGATE
                     to a URL opens a tab when there is none)
  --kind K           act | retrieve | verify | wait_for | navigate
  --ref REF          act on this ref (from an earlier result) instead of choosing
  --sure P           act only when System 1's top choice has probability P
                     or more (default ${lib.SURE_BY_MODEL['4b-vision']}; VERIFY says yes or no at ${lib.SURE})
  --candidates N     list the top N candidates with their probabilities; do nothing
  --dry-run          ACT: say which control it would use, without acting
  --full             print the whole page snapshot (the escape hatch)
  --timeout S        WAIT_FOR: give up after S seconds (default ${WAIT_DEFAULT_S})
  --from DIR|URL     another kev bundle instead of kev-4b-vision: a folder, or
                     a bundle directory's URL (fetched once)
  --require-gpu      stop when there is no WebGPU or it is a software adapter
                     (SwiftShader), where kev runs ~10x slower
  --retrieve-budget N  RETRIEVE: return System 1's most likely texts, in page
                     order, until N characters (default 1200)
  --json             print the result as JSON
  --idle-minutes N   serve: stop after N minutes without a call (default: never)
  --local            do the work in this process: start no intent serve, and
                     use none that runs (a call otherwise goes to the server, whose --from,
                     --retrieve-budget and --require-gpu apply)

OUTPUT
  ✓ what was done, then what changed (address, values, new controls)
  ?  System 1 was not sure: nothing was done; the candidates follow, each
     with its ref. Say more in --intent, or pass --ref.
  A result names refs (e12) that the next call can pass as --ref.
  A page that slicc could not finish checking is opened again, twice at most.

FILES
  $XDG_CACHE_HOME/intent (default ~/.cache/intent)        kev bundles
  $XDG_STATE_HOME/intent (default ~/.local/state/intent)  the last tab and refs
`.trim();

function startServer(idleMinutes) {
  const { spawn } = require('child_process');
  const args = [__filename, 'serve', '--idle-minutes', String(idleMinutes)];
  const child = spawn('jsh', args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

const { call, raw, serve } = createIntent({ exec, fs, browser, startServer });
const P = { prefix: 'intent' };

// ── main ──────────────────────────────────────────────────────────────

function requestFromFlags(flags) {
  const pick = (...names) => names.map((n) => flags[n]).find((v) => v !== undefined);
  const bool = (v) => (v === undefined ? undefined : v === true || /^(1|true|yes|on)$/i.test(String(v)));
  const raw = {
    intent: typeof flags.intent === 'string' ? flags.intent : undefined,
    kind: pick('kind'),
    ref: pick('ref'),
    tab: pick('tab'),
    sure: pick('sure'),
    candidates: pick('candidates'),
    dryRun: bool(pick('dry-run')),
    full: bool(pick('full')),
    timeout: pick('timeout'),
    json: bool(pick('json')),
    model: pick('model'),
  };
  for (const k of Object.keys(raw)) if (raw[k] === undefined) delete raw[k];
  return raw;
}

async function pull(flags) {
  const say = (line) => console.error(`intent: ${line}`);
  if (flags.from !== undefined) {
    const url = typeof flags.from === 'string' ? flags.from : '';
    const name = lib.bundleFolder(url);
    if (!name) cli.die('intent pull --from takes the URL of a kev bundle directory', P);
    console.log(`kev bundle ${url}: ready in ${await kevRuntime.pullUrl(url, name, say)}`);
    return;
  }
  const model = typeof flags.model === 'string' ? flags.model : '4b-vision';
  if (!kevRuntime.MODELS[model])
    cli.die(
      `--model is ${Object.keys(kevRuntime.MODELS).join(', ')}; load another kev bundle with --from`,
      P
    );
  console.log(`kev-${model}: ready in ${await kevRuntime.pullModel(model, say)}`);
}

// process.exit: a pending timer (a hung CDP call raced by settle) must not
// hold the result back.
function finish(answer) {
  if (answer.stdout) console.log(answer.stdout);
  if (answer.stderr) console.error(answer.stderr);
  process.exit(answer.exitCode || 0);
}

async function main() {
  const parsed = process.argv.parseFlags();
  const flags = parsed.flags;
  const sub = parsed.positional[0] || '';
  if (flags.help || flags.h || sub === 'help') cli.help(HELP);
  const badRetrieve = lib.retrieveFlagError(flags.retrieve);
  if (badRetrieve) cli.die(badRetrieve, P);
  if (sub === 'serve') {
    let stopping = false;
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.on(signal, () => {
        if (stopping) process.exit(130);
        stopping = true;
      });
    await serve(flags, { stop: () => stopping });
    return;
  }
  if (sub === 'pull') {
    await pull(flags);
    return;
  }
  // A playwright-cli command, run as it is: only with its intent stated.
  // Read from the raw arguments: parseFlags would take a word after a bare
  // flag (`--local screenshot`) as that flag's value.
  const pass = lib.passthrough(process.argv.slice(2));
  if (pass) {
    if (typeof pass.intent !== 'string' || !pass.intent.trim()) {
      cli.die(
        `playwright-cli ${pass.argv[0]} needs --intent "<what you want and why>": every browser command states its intent`,
        { ...P, exitCode: 2 }
      );
    }
    finish(await raw(pass.argv));
  }
  if (sub) cli.die(`unknown command: ${sub}\nRun 'intent --help' for usage.`, P);
  if (flags.intent === true) {
    cli.die('--intent needs text; an intent that starts with "-" goes as --intent="-…"', P);
  }
  const { req, error } = lib.cleanRequest(requestFromFlags(flags));
  if (error) cli.die(error, P);
  finish(await call(req, flags));
}

try {
  await main();
} catch (err) {
  cli.die(String(err?.message || err), P);
}
