#!/usr/bin/env jsh
// intent-arm — run one goal with a scoop that browses through one tool:
//   --tool intent          the scoop is told to use `intent` alone; this
//                          process serves its requests (intent-core.js)
//   --tool playwright-cli  the control: the same scoop with raw playwright-cli
// The result (--json) counts the tool calls, the characters each returned
// (context per step), and the intent calls' latency.

const browser = require('sliccy:browser');
const cli = require('sliccy:cli');
const fs = require('fs');
const exec = require('sliccy:exec');
const os = require('os');
const path = require('path');
const lib = require('./intent.js');
const page = require('./snapshot.js');
const { createIntent, stateDir } = require('./intent-core.js');
const { toolCalls, turnsIn, stats } = require('./transcript.js');
const {
  TOOLSETS,
  THINKING,
  allowedCommands,
  outcomeCounts,
  audit,
  runId,
  checkUrl,
  prompt,
  printable,
} = require('./arm.js');

const ARM_DIR = path.join(stateDir(), 'arm');
const SESSIONS = path.join(os.tmpdir(), 'agent-sessions');
const P = { prefix: 'intent-arm' };
const TOOLS = ['intent', 'playwright-cli'];

const HELP = `
intent-arm — run one goal with a scoop that browses through one tool

USAGE
  intent-arm [--url URL] --goal TEXT|--goal-file PATH --tool intent|playwright-cli
                 [--model PROVIDER/MODEL] [--thinking LEVEL] [--time-limit S] [--json] [--private]
                 [--toolset browser|full]
                 [--s1-from DIR|URL] [--require-gpu] [--retrieve-budget CHARS]

intent's System 1 is kev-4b-vision unless --s1-from names another kev
bundle; its RETRIEVE returns the most likely texts up to --retrieve-budget
characters (default 1200). This is the configuration BU Bench V2.1 measured.

Without --url no page is open: the scoop opens the site the goal names
itself (a bench task), and the run id ends in -run.

--toolset full lets the scoop use every command, except playwright-cli,
playwright and puppeteer: their commands go through
\`intent <command> … --intent "<what and why>"\`. Default: browser, the text
utilities only. SLICC tells a scoop its commands but doesn't enforce them, so
result.json counts scripts that drive the browser around the tool (bypass)
and bare browser commands (barePlaywright).

--model is the scoop's model, such as
amazon-bedrock/us.anthropic.claude-sonnet-5-5. Default: the caller's.

--thinking passes the scoop's reasoning level to agent (off, minimal, low,
medium, high, xhigh).

--goal-file reads the goal from a file, keeping it off the command line.
--private prints the run id and numbers only: the answer, the final URL and
everything else drawn from the task or its pages stay in the run's folder
(result.json, transcript.md, calls.jsonl, decisions/, …), for a bench to read
into its encrypted trace.

Prints the run's numbers; the files are in
$XDG_STATE_HOME/intent/arm/<run>/ (default ~/.local/state/intent/arm/<run>/).
Run it in an agent's bash: SLICC's \`agent\` command starts the scoop. Its
tokens and cost are in SLICC's own Spend, not in the result.
`.trim();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readTranscript(scoop) {
  for (const dir of [path.join(SESSIONS, os.userInfo().username), SESSIONS]) {
    const text = await fs.promises.readFile(path.join(dir, `${scoop}.md`), 'utf8').catch(() => '');
    if (text) return text;
  }
  return '';
}

/** The scripts a scoop left in its directory (a few hundred at most), for the audit. */
async function scriptsIn(root, dir = root, depth = 0, out = []) {
  if (depth > 4 || out.length >= 300) return out;
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (out.length >= 300) break;
    const path = `${dir}/${name}`;
    let st = null;
    try {
      st = await fs.promises.stat(path);
    } catch {
      continue;
    }
    if (st && st.isDirectory()) await scriptsIn(root, path, depth + 1, out);
    else if (/\.(m?js|cjs|ts|jsh|py|sh)$/.test(name) && (st?.size ?? 0) <= 512 * 1024) {
      try {
        out.push({ name: path.slice(root.length + 1), text: String(await fs.promises.readFile(path, 'utf8')) });
      } catch {}
    }
  }
  return out;
}

async function main() {
  const { flags } = process.argv.parseFlags();
  if (flags.help || flags.h) cli.help(HELP);
  const url = typeof flags.url === 'string' ? flags.url : '';
  // --goal-file: the task text read from a file, so it is not on the
  // command line a bench runner may log.
  let goal = typeof flags.goal === 'string' ? flags.goal : '';
  if (!goal && typeof flags['goal-file'] === 'string') {
    try {
      goal = String(await fs.promises.readFile(flags['goal-file'], 'utf8')).trim();
    } catch {
      cli.die(`cannot read --goal-file ${flags['goal-file']}`, P);
    }
  }
  const tool = flags.tool;
  if (!goal || !TOOLS.includes(tool)) cli.die('usage: intent-arm [--url URL] --goal TEXT|--goal-file PATH --tool intent|playwright-cli', P);
  const badUrl = checkUrl(url);
  if (badUrl) cli.die(badUrl, P);
  const priv = Boolean(flags.private);
  const toolset = typeof flags.toolset === 'string' ? flags.toolset : 'browser';
  if (!TOOLSETS.includes(toolset)) cli.die(`--toolset is one of ${TOOLSETS.join(', ')}`, P);
  const thinking = typeof flags.thinking === 'string' ? flags.thinking : null;
  if (thinking && !THINKING.includes(thinking)) cli.die(`--thinking is one of ${THINKING.join(', ')}`, P);
  // --retrieve budget: kept for command lines that name the default.
  const badRetrieve = lib.retrieveFlagError(flags.retrieve);
  if (badRetrieve) cli.die(badRetrieve, P);
  const model = typeof flags.model === 'string' ? flags.model : null;
  const callersModel = process.env.PI_MODEL ? `${process.env.PI_PROVIDER}/${process.env.PI_MODEL}` : null;
  const limitS = Math.max(30, Number.parseFloat(flags['time-limit']) || 900);
  const run = runId(url);
  const dir = `${ARM_DIR}/${run}`;
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const callLog = `${dir}/calls.jsonl`;
  const started = Date.now();

  let finished = false;
  let serving = null;
  let system1Info = null;
  if (tool === 'intent') {
    const core = createIntent({ exec, fs, browser, callLog });
    const s1 = {
      // --s1-model: kept for command lines that name the default (4b-vision).
      ...(typeof flags['s1-model'] === 'string' ? { model: flags['s1-model'] } : {}),
      ...(typeof flags['s1-from'] === 'string' ? { from: flags['s1-from'] } : {}),
      ...(flags['require-gpu'] ? { 'require-gpu': true } : {}),
      // The training log: what System 1 saw and chose on every call (intent-core.js).
      'log-dir': `${dir}/decisions`,
      ...(flags['retrieve-budget'] ? { 'retrieve-budget': Number(flags['retrieve-budget']) } : {}),
    };
    // System 1 loads before the agent starts: a missing bundle or, with
    // --require-gpu, a software WebGPU adapter ends the run here, at once.
    try {
      const loaded = await core.warm(s1);
      system1Info = { name: loaded.name, runtime: loaded.runtime || null, loadMs: loaded.loadMs ?? null };
    } catch (err) {
      const failed = { run, tool, ok: false, error: `System 1 did not load: ${String(err?.message || err)}` };
      await fs.promises.writeFile(`${dir}/result.json`, JSON.stringify(failed, null, 2));
      if (flags.json) cli.out(printable(failed, { private: priv }));
      else console.error(`intent-arm: ${priv ? `System 1 did not load (${dir}/result.json)` : failed.error}`);
      process.exit(1);
    }
    serving = core.serve(s1, { stop: () => finished });
  }

  const cwd = `${dir}/scoop`;
  await fs.promises.mkdir(cwd, { recursive: true });
  const scoop = `arm-${crypto.randomUUID().slice(0, 8)}`;
  const job = exec.start([
    'agent',
    '--name',
    scoop,
    ...(model ? ['--model', model] : []),
    ...(thinking ? ['--thinking', thinking] : []),
    cwd,
    allowedCommands(tool, toolset),
    prompt(url, goal, tool, toolset),
  ]);
  if (job.stdin && job.stdin.end) job.stdin.end();
  let timedOut = false;
  const timer = new Promise((resolve) =>
    setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, limitS * 1000)
  );
  let done = await Promise.race([job.done, timer]);
  if (!done) {
    job.kill('SIGTERM');
    done = await Promise.race([job.done, sleep(10000).then(() => null)]);
    await exec.spawn(['agent', 'stop', scoop]);
  }
  finished = true;
  if (serving) await Promise.race([serving, sleep(5000)]);
  const seconds = (Date.now() - started) / 1000;

  const stdout = String((done && done.stdout) || '');
  const stderr = String((done && done.stderr) || '');
  const transcript = await readTranscript(scoop);
  if (transcript) await fs.promises.writeFile(`${dir}/transcript.md`, transcript);
  await fs.promises.writeFile(`${dir}/answer.txt`, stdout.trim());
  const calls = toolCalls(transcript);
  // Around the rules: scripts that drive the browser themselves, bare browser commands.
  const checked = audit(calls, await scriptsIn(cwd));
  // A call may chain several commands ("fill …; check …; click …"): count
  // the shell calls that use the tool, and the tool invocations in them.
  const word = `(^|[;&|\\s(])${tool.replace('-', '\\-')}\\s`;
  const browsing = calls.filter((c) => new RegExp(word).test(` ${c.command} `) && !/--help\b/.test(c.command));
  const invocations = browsing.reduce((n, c) => n + (` ${c.command} `.match(new RegExp(word, 'g')) || []).length, 0);

  // The intent calls as the server logged them: latency and outcome per call.
  const intentLog = fs.existsSync(callLog)
    ? String(await fs.promises.readFile(callLog, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const count = (xs, key) => {
    const m = {};
    for (const x of xs) m[x[key]] = (m[x[key]] || 0) + 1;
    return m;
  };

  // The final page: the last tab the scoop named, or intent served.
  const named = [...calls.map((c) => c.command).join('\n').matchAll(/\b([0-9A-F]{32})\b/g)];
  const tab =
    tool === 'intent' ? (intentLog.findLast((e) => e.tab)?.tab ?? null) : (named.at(-1)?.[1] ?? null);
  let finalUrl = null;
  let finalText = '';
  if (tab) {
    const snap = await exec.spawn(['playwright-cli', 'snapshot', `--tab=${tab}`]);
    if (snap.exitCode === 0) {
      const shot = page.parseSnapshot(snap.stdout);
      finalUrl = shot.url;
      finalText = page.pageTextLines(shot, null, 4000).join('\n');
      await fs.promises.writeFile(`${dir}/final.snapshot.txt`, snap.stdout);
    }
    const shotPath = `${dir}/final.png`;
    await exec.spawn(['playwright-cli', 'screenshot', `--tab=${tab}`, `--filename=${shotPath}`]);
  }

  // What the bench judge reads for a goal with a rubric.
  // The scoop's transcript is written when it exits: a run stopped at the
  // time limit has none (a Paperclips run, 2026-10-03). Its intent calls are
  // still in the call log, so the judge reads those instead.
  const fromLog = intentLog.map((e) => `intent ${e.kind} "${String(e.intent).slice(0, 200)}" → ${e.outcome || `error: ${String(e.error || '').slice(0, 200)}`}`);
  const judge = {
    steps: calls.length ? calls.map((c) => `${c.command.slice(0, 300)} → ${c.result.replace(/\s+/g, ' ').slice(0, 500)}`) : fromLog,
    finalResult: [`The agent's answer: ${stdout.trim().slice(0, 2000) || '(none)'}`, `Final page (${finalUrl || 'unknown'}):`, finalText || '(none)'].join('\n'),
    screenshots: fs.existsSync(`${dir}/final.png`) ? ['final.png'] : [],
  };
  await fs.promises.writeFile(`${dir}/judge.json`, JSON.stringify(judge));

  const failed = !timedOut && done?.exitCode !== 0;
  const result = {
    run,
    tool,
    ...(failed ? { ok: false, error: stderr.trim().slice(0, 500) || 'the scoop failed' } : {}),
    model: model || callersModel,
    toolset,
    thinking,
    ...checked,
    seconds: Math.round(seconds * 10) / 10,
    timedOut,
    exitCode: done ? done.exitCode : null,
    steps: browsing.length,
    // No transcript (stopped at the time limit): the intent calls, as logged.
    ...(calls.length ? {} : { stepsFromLog: intentLog.length }),
    invocations,
    // The caller's escape hatches: naming a ref after a "not sure", or the raw snapshot.
    refCalls: browsing.filter((c) => /--ref[= ]/.test(c.command)).length,
    fullCalls: browsing.filter((c) => /--full\b/.test(c.command)).length,
    toolCalls: calls.length,
    turns: turnsIn(transcript) || null,
    // Context per step: what each tool call put into the scoop's context.
    resultChars: stats(browsing.map((c) => c.chars)),
    intent:
      tool === 'intent'
        ? {
            calls: intentLog.length,
            ms: stats(intentLog.map((e) => e.ms || 0)),
            kinds: count(intentLog, 'kind'),
            outcomes: outcomeCounts(intentLog),
            system1Calls: intentLog.filter((e) => e.s1).length,
          }
        : null,
    finalUrl,
    tab,
    system1: system1Info,
    answer: stdout.trim().slice(0, 500),
  };
  await fs.promises.writeFile(`${dir}/result.json`, JSON.stringify(result, null, 2));
  if (flags.json) cli.out(printable(result, { private: priv }));
  else if (failed) console.error(`intent-arm: ${priv ? `the scoop failed (${dir}/result.json)` : result.error}`);
  else {
    console.log(`${tool}: ${result.steps} steps in ${result.seconds} s${timedOut ? ' (time limit)' : ''}`);
    console.log(`  context per step: ${result.resultChars ? `${result.resultChars.mean} chars mean, ${result.resultChars.max} max` : 'n/a'}`);
    console.log(`  files: ${dir}`);
  }
  // A scoop killed at the time limit can leave timers behind.
  process.exit(failed ? 1 : 0);
}

try {
  await main();
} catch (err) {
  const message = String(err?.message || err);
  // --private: an error can quote the task or a page, so it stays in the run's files.
  if (process.argv.includes('--private')) {
    await fs.promises.mkdir(ARM_DIR, { recursive: true }).catch(() => {});
    await fs.promises.writeFile(`${ARM_DIR}/last-error.txt`, message).catch(() => {});
    cli.die(`failed; the error is in ${ARM_DIR}/last-error.txt`, P);
  }
  cli.die(message, P);
}
