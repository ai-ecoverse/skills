import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { answer, network } from './redirects.js';
import { run } from './run.js';

const PAGE = 'https://main--s--o.aem.page/page';
const command = (body) => `#!/bin/bash\n${body}\n`;

function put(curl) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aem-put-'));
  const bin = path.join(root, 'bin');
  const cwd = path.join(root, 'cwd');
  for (const dir of [bin, cwd]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(cwd, 'page.html'), '<main>neu</main>');
  const record = `for a; do case $a in data=@*) f=\${a#data=@}; cat "\${f%%;*}" > '${root}/sent';; esac; done`;
  const tools = { jerk: 'echo made-up-token', curl: `${record}\n${curl}` };
  for (const [name, body] of Object.entries(tools))
    fs.writeFileSync(path.join(bin, name), command(body), { mode: 0o755 });
  const r = spawnSync('jsh', [path.resolve('scripts/aem'), 'put', PAGE, 'page.html', '--hlx5'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const sent = fs.readFileSync(path.join(root, 'sent'), 'utf8');
  const left = fs.readdirSync(cwd);
  fs.rmSync(root, { recursive: true, force: true });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, sent, left };
}

test('aem put leaves no copy of the page behind, however the upload ends', () => {
  for (const [curl, status, says] of [
    ["echo '{}'", 0, 'Saved: page.html'],
    [`echo '{"status":401}'`, 1, 'authentication failed'],
    ['echo refused >&2; exit 7', 1, 'refused'],
  ]) {
    const r = put(curl);
    is(r.status, status, r.stderr);
    ok(`${r.stdout}${r.stderr}`.includes(says), r.stderr);
    is(r.sent, '<main>neu</main>');
    is(r.left, ['page.html']);
  }
});

const KEY = { id: 'jti-1', value: 'made-up-key-value', roles: ['admin'] };

async function create(words, respond, stored = 0) {
  const web = network((url, { method }) => respond(method, url));
  const exec = async () => ({ stdout: '', stderr: '', exitCode: 1 });
  exec.spawn = async (argv) => ({
    stdout: '',
    stderr: '',
    exitCode: argv[1] === 'set' ? stored : 1,
  });
  const r = await run(
    'scripts/aem-ext',
    ['auth', 'key', 'create', '--org', 'o', '--site', 's', '--register', ...words],
    {
      fetch: web.fetch,
      modules: {
        fs,
        'sliccy:exec': exec,
        'sliccy:skill': { token: async () => 'made-up-ims', config: async () => null },
      },
    }
  );
  return { ...r, asked: web.calls.map((c) => `${c.method} ${c.url}`) };
}

const site = (config, access) => (method, url) => {
  if (url.endsWith('/apiKeys.json')) return answer(KEY);
  return method === 'GET' ? config() : access();
};
const lost = () => {
  throw new TypeError('fetch failed');
};
const FAILURES = [
  [site(() => answer({ message: 'broken' }, 500), lost), 'HTTP 500'],
  [site(() => answer('<html>sign in</html>'), lost), 'was not JSON'],
  [site(lost, lost), 'fetch failed'],
  [
    site(
      () => answer({}),
      () => answer('', 401)
    ),
    '401 with the IMS user token',
  ],
];

test('a key that was made but not registered is still shown, once, and exits 1', async () => {
  for (const [respond, why] of FAILURES) {
    const text = await create([], respond);
    is(text.exitCode, 1);
    is(text.stdout.split(KEY.value).length, 2, text.stdout);
    ok(text.stderr.includes('registration FAILED') && text.stderr.includes(why), text.stderr);
    const json = await create(['--json'], respond);
    is(json.exitCode, 1);
    const { value, registered } = JSON.parse(json.stdout);
    is({ value, registered }, { value: KEY.value, registered: false });
  }
});

test('a registered key exits 0, and a stored one is not printed', async () => {
  const good = site(
    () => answer({}),
    () => answer({})
  );
  const shown = await create([], good);
  is(shown.exitCode, 0, shown.stderr);
  is(shown.asked.length, 3);
  const stored = await create(['--save-secret'], good);
  is(stored.exitCode, 0, stored.stderr);
  ok(!`${stored.stdout}${stored.stderr}`.includes(KEY.value));
});

test('a bad --save-secret name is refused before a key is made', async () => {
  const r = await create(['--save-secret', 'no spaces'], () => answer(KEY));
  is(r.exitCode, 1);
  ok(r.stderr.includes('invalid --save-secret name'), r.stderr);
  is(r.asked, []);
});
