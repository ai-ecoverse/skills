import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { setExecGrant } from '../assets/cf-slicc/exec-grant.mjs';

const ASSETS = path.join(process.cwd(), 'assets/cf-slicc');
const GRANT = '{ argv = [["/usr/bin/node", "/opt/user/node_modules/cf/bin/cf"]] }';
const KEY = 'CLOUDFLARE_API_TOKEN';

test('exec grant: added as a new [exec] table to an empty policy', () => {
  is(setExecGrant('', KEY, GRANT), `[exec]\n${KEY} = ${GRANT}\n`);
});

test('exec grant: a broader existing grant is replaced, other keys and tables kept', () => {
  const before = `[exec]\nNPM_TOKEN = true\n${KEY} = { shell = true }\n\n[exits]\n${KEY} = ["page"]\n`;
  is(
    setExecGrant(before, KEY, GRANT),
    `[exec]\nNPM_TOKEN = true\n${KEY} = ${GRANT}\n\n[exits]\n${KEY} = ["page"]\n`
  );
});

test('exec grant: a key in another table does not count as the grant', () => {
  const before = `[exits]\n${KEY} = ["page"]\n\n[exec]\nNPM_TOKEN = true\n`;
  is(
    setExecGrant(before, KEY, GRANT),
    `[exits]\n${KEY} = ["page"]\n\n[exec]\nNPM_TOKEN = true\n${KEY} = ${GRANT}\n`
  );
});

test('exec grant: a multi-line value is refused, not half-replaced', () => {
  let err = null;
  try {
    setExecGrant(`[exec]\n${KEY} = { argv = [\n  ["/bin/x"]\n] }\n`, KEY, GRANT);
  } catch (e) {
    err = e;
  }
  ok(err && /several lines/.test(err.message));
});

function sandbox({
  create = '{"value":"cf-token-value-123456"}',
  fnoxFails = false,
  denyCat = false,
  policy = '',
} = {}) {
  const dir = fs.mkdtempSync(path.join(process.env.HOME || '/tmp', '.seal-test-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const stub = (name, body) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    fs.chmodSync(path.join(bin, name), 0o755);
  };
  stub('sudo', `${denyCat ? '[ "$1" = cat ] && exit 1\n' : ''}exec "$@"`);
  stub('sealed', `echo "${KEY}\tfnox_proxy_x\tactive"`);
  stub(
    'fnox',
    `cat > "${dir}/fnox-stdin"; echo "$@" > "${dir}/fnox-args"; ${fnoxFails ? 'exit 1' : 'exit 0'}`
  );
  fs.writeFileSync(path.join(dir, 'create.json'), create);
  stub(
    'cf-stub',
    [
      `case "$1 $2 $3 $4" in`,
      `  "auth whoami  ") echo '{"accounts":[{"id":"a1","name":"Acct"}]}' ;;`,
      `  "user get  ") echo '{"id":"u1"}' ;;`,
      `  "user tokens permission-groups list") echo '[{"id":"g1","name":"Zone Read","scopes":["com.cloudflare.api.account.zone"]}]' ;;`,
      `  "user tokens create --body"*) printf '%s' "$5" > "${dir}/create-body"; cat "${dir}/create.json" ;;`,
      `  "auth logout  ") touch "${dir}/logged-out" ;;`,
      `esac`,
    ].join('\n')
  );
  const policyFile = path.join(dir, 'secrets-policy.toml');
  fs.writeFileSync(policyFile, policy);
  const run = (...args) =>
    spawnSync('sh', [path.join(ASSETS, 'seal-token.sh'), ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: dir,
        PATH: `${bin}:${process.env.PATH}`,
        CF: `${bin}/cf-stub`,
        SECRETS_POLICY: policyFile,
      },
    });
  const read = (f) =>
    fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null;
  return { dir, run, read, policyFile };
}

test('seal-token: seals the minted value, sets the exact grant, logs cf out', () => {
  const s = sandbox({ policy: `[exec]\n${KEY} = { shell = true }\n` });
  const r = s.run();
  is(r.status, 0, r.stderr);
  is(s.read('fnox-stdin'), 'cf-token-value-123456');
  ok(/^set CLOUDFLARE_API_TOKEN --global/.test(s.read('fnox-args')));
  is(s.read('secrets-policy.toml'), `[exec]\n${KEY} = ${GRANT}\n`);
  is(JSON.parse(s.read('create-body')).policies, [
    {
      effect: 'allow',
      permission_groups: [{ id: 'g1' }],
      resources: { 'com.cloudflare.api.account.a1': { 'com.cloudflare.api.account.zone.*': '*' } },
    },
  ]);
  ok(s.read('logged-out') !== null);
  ok(!r.stdout.includes('cf-token-value-123456') && !r.stderr.includes('cf-token-value-123456'));
});

test('seal-token: no token from cf means no seal, no policy change, no logout', () => {
  const s = sandbox({ create: '{"success":false}', policy: '[exec]\n' });
  const r = s.run();
  ok(r.status !== 0);
  is(s.read('fnox-stdin'), null);
  is(s.read('secrets-policy.toml'), '[exec]\n');
  is(s.read('logged-out'), null);
});

test('seal-token: a failed fnox set leaves the policy and the login alone', () => {
  const s = sandbox({ fnoxFails: true, policy: '' });
  const r = s.run();
  ok(r.status !== 0);
  ok(/fnox set failed/.test(r.stderr));
  is(s.read('secrets-policy.toml'), '');
  is(s.read('logged-out'), null);
});

test('seal-token: an unreadable policy stops it before anything is minted or written', () => {
  const before = `[exec]\nNPM_TOKEN = true\n\n[limits]\nmaterialize_per_minute = 10\n`;
  const s = sandbox({ denyCat: true, policy: before });
  const r = s.run();
  ok(r.status !== 0);
  ok(/could not read/.test(r.stderr));
  is(s.read('secrets-policy.toml'), before);
  is(s.read('fnox-stdin'), null);
  is(s.read('logged-out'), null);
});

test('seal-token --dry-run creates and changes nothing', () => {
  const s = sandbox({ policy: '' });
  const r = s.run('--dry-run');
  is(r.status, 0, r.stderr);
  is(s.read('fnox-stdin'), null);
  is(s.read('secrets-policy.toml'), '');
  is(s.read('logged-out'), null);
});

function wrapper(sealedOk) {
  const dir = fs.mkdtempSync(path.join(process.env.HOME || '/tmp', '.wrap-test-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const cf = path.join(dir, 'cf/bin/cf');
  fs.mkdirSync(path.dirname(cf), { recursive: true });
  fs.writeFileSync(cf, 'console.log("direct " + process.argv.slice(2).join(" "));\n');
  for (const [name, body] of [
    ['sealed', sealedOk ? 'exit 0' : 'exit 1'],
    ['fnox', 'echo "fnox $*"'],
  ]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  const r = spawnSync('sh', [path.join(ASSETS, 'cf-wrapper.sh'), 'zones', 'list'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CF_BIN: cf },
  });
  return { ...r, cf };
}

test('cf wrapper: a sealed token runs cf through fnox exec with the granted argv', () => {
  const r = wrapper(true);
  is(r.stdout.trim(), `fnox exec -- /usr/bin/node ${r.cf} zones list`);
});

test('cf wrapper: without a sealed token cf runs directly on its own login', () => {
  const r = wrapper(false);
  is(r.stdout.trim(), 'direct zones list');
});

function install(have) {
  const dir = fs.mkdtempSync(path.join(process.env.HOME || '/tmp', '.install-test-'));
  const skill = path.join(dir, 'skill');
  fs.mkdirSync(path.join(skill, 'assets'), { recursive: true });
  fs.cpSync(ASSETS, path.join(skill, 'assets/cf-slicc'), { recursive: true });
  fs.writeFileSync(
    path.join(skill, 'package.json'),
    JSON.stringify({ dependencies: { cf: '9.8.7' } })
  );
  const root = path.join(dir, 'opt-user');
  const cf = path.join(root, 'node_modules/cf');
  fs.mkdirSync(path.join(cf, 'bin'), { recursive: true });
  if (have) fs.writeFileSync(path.join(cf, 'package.json'), JSON.stringify({ version: have }));
  fs.chmodSync(path.join(root, 'node_modules'), 0o700);
  fs.writeFileSync(
    path.join(cf, 'bin/cf'),
    'console.log("cf " + process.argv.slice(2).join(" "));\n'
  );
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const [name, body] of [
    ['sudo', `echo "$*" >> "${dir}/sudo-log"; exec "$@"`],
    ['pnpm', `echo "$(pwd) $*" > "${dir}/pnpm-log"`],
    ['chown', 'exit 0'],
    ['sealed', 'exit 1'],
  ]) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`);
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  const dest = path.join(dir, 'usr-local-bin/cf');
  const r = spawnSync('sh', [path.join(skill, 'assets/cf-slicc/install.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CF_USER_ROOT: root,
      CF_WRAPPER: dest,
      CF_BIN: path.join(cf, 'bin/cf'),
    },
  });
  const read = (f) =>
    fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : null;
  return { ...r, root, dest, read };
}

test('install: adds the cf version the package pins to /opt/user, then the wrapper', () => {
  const r = install('1.0.0');
  is(r.status, 0, r.stderr);
  is(r.read('pnpm-log'), `${r.root} add --ignore-scripts cf@9.8.7\n`);
  is(fs.readFileSync(r.dest, 'utf8'), fs.readFileSync(path.join(ASSETS, 'cf-wrapper.sh'), 'utf8'));
  is(r.stdout.trim(), 'cf --version');
  is(r.read('sudo-log').split('\n').filter(Boolean).length, 1);
});

test('install: the pinned cf already in /opt/user is not installed again', () => {
  const r = install('9.8.7');
  is(r.status, 0, r.stderr);
  is(r.read('pnpm-log'), null);
  ok(fs.existsSync(r.dest));
});

test('install: a private /opt/user left by an earlier install is opened up for every user', () => {
  const r = install('9.8.7');
  is(r.status, 0, r.stderr);
  is(fs.statSync(path.join(r.root, 'node_modules')).mode & 0o777, 0o755);
  is(fs.statSync(path.join(r.root, 'node_modules/cf/bin/cf')).mode & 0o077, 0o044);
});
