import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

function setup() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'interview-me-cli-')));
  const calls = [];
  const replies = {};
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    const { status = 200, body = {} } = replies[`${options.method} ${new URL(url).pathname}`] ?? {};
    return new Response(JSON.stringify(body), { status });
  };
  const cli = (words, { spawn, env = {}, token = async (name) => `${name}-token` } = {}) =>
    run('scripts/interview-me.jsh', words, {
      modules: {
        os: { homedir: () => home },
        http,
        'sliccy:skill': { token },
        'sliccy:exec': { spawn },
      },
      env,
      fetch,
    });
  const config = () =>
    JSON.parse(fs.readFileSync(path.join(home, '.local/state/interview-me/config.json')));
  return { home, calls, replies, cli, config, clean: () => fs.rmSync(home, { recursive: true }) };
}

test('brief and set change the settings and check their values', async () => {
  const s = setup();
  is((await s.cli(['brief', 'Ask about my garden'])).exitCode, 0);
  const words = [
    'set',
    'voice=ara',
    'x_search=false',
    'web_domains=x.ai, a.b',
    'session_minutes=3',
  ];
  is((await s.cli(words)).exitCode, 0);
  const saved = s.config();
  is(
    [saved.brief, saved.voice, saved.xSearch, saved.webAllowedDomains, saved.sessionMinutes],
    ['Ask about my garden', 'ara', false, ['x.ai', 'a.b'], 3]
  );
  is(saved.kbPath, `${s.home}/interviews/kb/`);
  for (const pair of ['session_minutes=11', 'x_search=maybe', 'kb_mode=cloud', 'nope=1', 'voice'])
    is((await s.cli(['set', pair])).exitCode, 1, pair);
  is((await s.cli(['set', 'kb_mode=collection'])).exitCode, 1);
  is(s.config().sessionMinutes, 3);
  is(fs.statSync(path.join(s.home, '.local/state/interview-me/config.json')).mode & 0o077, 0);
  is((await s.cli(['reset'])).exitCode, 0);
  is(s.config().voice, 'eve');
  s.clean();
});

test('ingest creates a collection, uploads the notes and attaches them', async () => {
  const s = setup();
  const notes = path.join(s.home, 'notes');
  fs.mkdirSync(notes);
  fs.writeFileSync(path.join(notes, 'a.md'), '# A');
  fs.writeFileSync(path.join(notes, 'b.png'), 'x');
  s.replies['POST /v1/collections'] = { body: { collection_id: 'collection_1' } };
  s.replies['POST /v1/files'] = { body: { id: 'file_1' } };
  const r = await s.cli(['collections', 'ingest', notes, '--json']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), {
    collectionId: 'collection_1',
    files: [{ name: 'a.md', fileId: 'file_1' }],
  });
  is(
    s.calls.map(({ url }) => new URL(url).pathname),
    ['/v1/collections', '/v1/files', '/v1/collections/collection_1/documents/file_1']
  );
  is(s.calls[0].headers.authorization, 'Bearer xai-token');
  is(JSON.parse(s.calls[2].body), {
    file_id: 'file_1',
    collection_id: 'collection_1',
    fields: {},
  });
  s.clean();
});

test('an xAI error is shown and fails; delete needs --confirm', async () => {
  const s = setup();
  s.replies['GET /v1/collections'] = { status: 403, body: { error: 'no credits' } };
  const r = await s.cli(['collections', 'list']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('xAI answered 403: no credits'), r.stderr);
  is((await s.cli(['collections', 'delete', 'collection_1'])).exitCode, 1);
  is(s.calls.length, 1);
  is((await s.cli(['collections', 'delete', 'collection_1', '--confirm'])).exitCode, 0);
  is(s.calls[1].method, 'DELETE');
  s.clean();
});

test('start opens the page, waits for the saved interview and prints it', async () => {
  const s = setup();
  const spawn = async (argv) => {
    is(argv.slice(0, 2), ['playwright-cli', 'open']);
    const data = { sessionDir: '/s', durationMs: 61000, userTurns: 4, endReason: 'cap' };
    await fetch(`${argv[2]}api/finished`, { method: 'POST', body: JSON.stringify({ data }) });
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  const env = { SLICC_PAGE_LOOPBACK_URL: 'http://127.0.0.1:{port}' };
  const r = await s.cli(['start', '--json'], { spawn, env });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), {
    saved: true,
    sessionDir: '/s',
    durationMs: 61000,
    userTurns: 4,
    endReason: 'cap',
  });
  ok(fs.existsSync(path.join(s.home, 'interviews', 'kb')));
  s.clean();
});

test('start without an xAI account fails before it opens a page', async () => {
  const s = setup();
  const spawn = () => ok(false, 'opened a tab');
  const token = async () => {
    throw new Error("skill.token('xai'): jerk: xai: sign in with jerk xai create");
  };
  const r = await s.cli(['start'], { spawn, token });
  is(r.exitCode, 1);
  ok(r.stderr.includes('jerk xai create'), r.stderr);
  s.clean();
});

test('--help prints the usage', async () => {
  const s = setup();
  for (const words of [['--help'], [], ['collections', '-h']]) {
    const r = await s.cli(words);
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith("interview-me — a spoken interview with xAI's Grok"));
  }
  s.clean();
});
