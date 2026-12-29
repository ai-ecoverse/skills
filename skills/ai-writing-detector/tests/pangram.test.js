import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const KEY = 'pg_test_key';
const STATE = '/home/tester/.local/state/ai-writing-detector/pangram.json';
const DONE = {
  stage: 'STAGE_SUCCESS',
  headline: 'AI Generated',
  prediction_short: 'AI',
  fraction_ai: 1,
  fraction_ai_assisted: 0,
  fraction_human: 0,
  windows: [
    {
      label: 'AI Generated',
      confidence: 'High',
      ai_assistance_score: 0.9,
      start_index: 0,
      end_index: 4,
    },
  ],
};

function legacy(initial = null) {
  let current = initial;
  return {
    current: () => current,
    config: async (updates) => {
      if (updates) current = { ...(current || {}), ...updates };
      return current;
    },
  };
}

function service(polls = [DONE]) {
  const calls = [];
  const answers = [...polls];
  const fetch = async (url, opts) => {
    const call = {
      route: url.replace('https://text.external-api.pangram.com', ''),
      at: Date.now(),
    };
    call.method = opts.method;
    call.key = opts.headers['x-api-key'];
    if (opts.body) call.body = JSON.parse(opts.body);
    calls.push(call);
    const body =
      call.route === '/task'
        ? { task_id: 'T1' }
        : call.route === '/models'
          ? { models: ['default', 'pangram-4'] }
          : answers.shift();
    const status = body.httpStatus || 200;
    return { ok: status < 400, status, text: async () => JSON.stringify(body) };
  };
  return { calls, fetch };
}

function pangram(
  words,
  { fs = nodeFs({ '/home/a.md': 'Some text' }), old = legacy(), ...rest } = {}
) {
  const modules = { fs, 'sliccy:skill': { config: old.config } };
  return run('scripts/pangram.jsh', words, { env: { PANGRAM_API_KEY: KEY }, modules, ...rest });
}

test('login keeps the key in a 0600 file in a 0700 state folder, and never prints it', async () => {
  const fs = nodeFs();
  fs.modes['/home/tester/.local/state/ai-writing-detector'] = 0o755;
  const old = legacy();
  const r = await pangram(['login', '--json'], { fs, old });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { stored: STATE });
  is(JSON.parse(fs.text(STATE)), { apiKey: KEY });
  is(fs.modes[STATE], 0o600);
  is(fs.modes['/home/tester/.local/state/ai-writing-detector'], 0o700);
  ok(
    !fs.ops.some(([op, p]) => op === 'writeFile' && p === STATE),
    'written by temp file and rename'
  );
  is(old.current(), null);
  ok(!(r.stdout + r.stderr).includes(KEY));
});

test('the stored key is used without the environment variable, from $XDG_STATE_HOME', async () => {
  const fs = nodeFs({ '/xdg/ai-writing-detector/pangram.json': `{"apiKey":"${KEY}"}` });
  const s = service();
  const r = await pangram(['models'], { fs, fetch: s.fetch, env: { XDG_STATE_HOME: '/xdg' } });
  is(r.exitCode, 0, r.stderr);
  is(r.stdout, 'default\npangram-4\n');
  is(s.calls[0].key, KEY);
});

test('a key left in skill.config() moves to the state file once', async () => {
  const fs = nodeFs();
  const old = legacy({ apiKey: KEY });
  const s = service();
  const r = await pangram(['models', '--json'], { fs, old, fetch: s.fetch, env: {} });
  is(r.exitCode, 0, r.stderr);
  is(s.calls[0].key, KEY);
  is(JSON.parse(fs.text(STATE)), { apiKey: KEY });
  is(old.current(), { apiKey: null, api_key: null });
});

test('without a key every command exits 2 before any request', async () => {
  for (const words of [['/home/a.md', '--json'], ['models'], ['review', '--path', '/home/a.md']]) {
    const r = await pangram(words, { env: {} });
    is([r.exitCode, r.stdout], [2, ''], words.join(' '));
    ok(r.stderr.startsWith('No Pangram API key.'), r.stderr);
  }
});

test('--json before the file is a switch, and waits for the task between polls', async () => {
  const s = service([{ stage: 'STAGE_RUNNING' }, DONE]);
  const r = await pangram(['--json', '/home/a.md', '--model', 'default', '--dashboard'], {
    fetch: s.fetch,
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).headline, 'AI Generated');
  is(s.calls[0].body, { text: 'Some text', model: 'default', public_dashboard_link: true });
  is(
    s.calls.map((c) => c.route),
    ['/task', '/task/T1', '/task/T1']
  );
  ok(s.calls[2].at - s.calls[1].at >= 450, 'half a second between polls');
});

test('the wait between polls yields to other work', async () => {
  const s = service([{ stage: 'STAGE_RUNNING' }, DONE]);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 50);
  await pangram(['/home/a.md'], { fetch: s.fetch });
  clearInterval(timer);
  ok(ticks >= 3, `${ticks} ticks`);
});

test('--no-wait prints the task id and does not poll', async () => {
  const s = service();
  const r = await pangram(['/home/a.md', '--no-wait'], { fetch: s.fetch });
  is([r.exitCode, r.stdout], [0, 'T1\n'], r.stderr);
  is(s.calls.length, 1);
  const json = await pangram(['/home/a.md', '--no-wait', '--json'], { fetch: service().fetch });
  is(JSON.parse(json.stdout), { task_id: 'T1', stage: 'submitted' });
});

test('- reads stdin, and an empty stdin exits 2', async () => {
  const s = service();
  const r = await pangram(['-'], { fetch: s.fetch, stdin: 'Piped text.' });
  is(r.exitCode, 0, r.stderr);
  is(s.calls[0].body.text, 'Piped text.');
  const tty = await pangram(['-'], { fetch: service().fetch });
  is([tty.exitCode, tty.stderr], [2, 'Input is empty.\n']);
});

test('review prints one contribution and refuses --no-wait', async () => {
  const r = await pangram(['review', '--path', '/home/a.md', '--id', 'p1'], {
    fetch: service().fetch,
  });
  const card = JSON.parse(r.stdout);
  is([card.source, card.id, card.severity, card.findings.length], ['pangram', 'p1', 'fail', 1]);
  const bad = await pangram(['review', '--path', '/home/a.md', '--no-wait']);
  is([bad.exitCode, bad.stdout], [2, '']);
});

test('a failed task or request exits non-zero once, a 401 with 2', async () => {
  const failed = await pangram(['/home/a.md', '--json'], {
    fetch: service([{ stage: 'STAGE_FAILED', headline: 'too short' }]).fetch,
  });
  is([failed.exitCode, failed.stdout], [1, '']);
  is(failed.stderr, '[pangram] task T1\ntoo short\n');
  const denied = await pangram(['/home/a.md'], {
    fetch: service([{ httpStatus: 401, message: 'bad key' }]).fetch,
  });
  is([denied.exitCode, denied.stderr], [2, '[pangram] task T1\nbad key (HTTP 401)\n']);
});
