import test, { is, ok } from 'tst';
import { fakeExec, json, linkedin, STATE } from './fixtures.js';

const CONFIG = `${STATE}/config.json`;
const CLIENT = { oauth: { clientId: 'app-id', clientSecret: 's3cret-value' }, auth: 'session' };
const CREDENTIALS = ['-p', 'client_id=app-id', '-p', 'client_secret=s3cret-value'];
const SCOPE = ['--scope', 'w_member_social openid profile'];

test('auth setup keeps the client in the private state folder and never prints the secret', async () => {
  const r = await linkedin(
    ['auth', 'setup', '--client-id=app-id', '--client-secret=s3cret-value'],
    {
      env: { XDG_STATE_HOME: '/xdg' },
    }
  );
  is(r.exitCode, 0, r.stderr);
  is(json(r.fs, '/xdg/linkedin/config.json').oauth, {
    clientId: 'app-id',
    clientSecret: 's3cret-value',
  });
  is(r.fs.modes['/xdg/linkedin'], 0o700);
  is(r.fs.modes['/xdg/linkedin/config.json'], 0o600);
  ok(!r.stdout.includes('s3cret'), 'secret not on stdout');
  is(
    Object.keys(r.fs.files).filter((p) => !p.startsWith('/xdg/linkedin/')),
    []
  );
});

test('auth login signs in with jerk linkedin create, as argv', async () => {
  const ex = fakeExec({
    'jerk linkedin': { stdout: 'linkedin: signed in\n', stderr: '', exitCode: 0 },
  });
  const r = await linkedin(['auth', 'login'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify(CLIENT) },
  });
  is(r.exitCode, 0, r.stderr);
  is(ex.shell, []);
  is(ex.spawned, [['jerk', 'linkedin', 'create', ...CREDENTIALS, ...SCOPE]]);
  ok(r.stdout.startsWith('linkedin: signed in\n'));
  is(JSON.parse(r.stdout.slice('linkedin: signed in\n'.length)), {
    authenticated: true,
    mode: 'oauth',
    via: 'jerk linkedin create',
  });
  is(json(r.fs, CONFIG), { ...CLIENT, auth: 'oauth' });
  is(r.fs.modes[CONFIG], 0o600);
});

test('auth login --force asks jerk to sign in again', async () => {
  const ex = fakeExec({ 'jerk linkedin': { stdout: '', stderr: '', exitCode: 0 } });
  const r = await linkedin(['auth', 'login', '--force'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify(CLIENT) },
  });
  is(r.exitCode, 0, r.stderr);
  is(ex.spawned, [['jerk', 'linkedin', 'create', ...CREDENTIALS, ...SCOPE, '--force']]);
});

test('auth login asks for the organization scopes when the config lists them', async () => {
  const ex = fakeExec({ 'jerk linkedin': { stdout: '', stderr: '', exitCode: 0 } });
  const org = { oauth: { ...CLIENT.oauth, scopes: ['w_organization_social'] } };
  const r = await linkedin(['auth', 'login'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify(org) },
  });
  is(r.exitCode, 0, r.stderr);
  is(ex.spawned[0].slice(-2), [
    '--scope',
    'w_member_social openid profile w_organization_social r_organization_social',
  ]);
});

test('auth login exits 4 when jerk is not installed', async () => {
  const ex = fakeExec({ 'jerk linkedin': { stdout: '', stderr: '', exitCode: 127 } });
  const r = await linkedin(['auth', 'login'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify(CLIENT) },
  });
  is(r.exitCode, 4);
  ok(r.stderr.includes('jerk is not installed'), r.stderr);
  is(json(r.fs, CONFIG).auth, 'session');
});

test("auth login stops with jerk's exit code and keeps session mode", async () => {
  const ex = fakeExec({
    'jerk linkedin': { stdout: '', stderr: 'jerk: linkedin: no browser\n', exitCode: 3 },
  });
  const r = await linkedin(['auth', 'login'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify(CLIENT) },
  });
  is(r.exitCode, 3);
  is(r.stderr, 'jerk: linkedin: no browser\n');
  is(json(r.fs, CONFIG).auth, 'session');
});

test('auth login without a client says how to add one and runs nothing', async () => {
  const ex = fakeExec();
  const r = await linkedin(['auth', 'login'], { exec: ex });
  is(r.exitCode, 1);
  ok(r.stderr.includes('Run: linkedin auth setup'));
  is(ex.spawned, []);
});

test('auth status asks jerk for the grant and never prints the token', async () => {
  const ex = fakeExec({
    'jerk linkedin': {
      stdout: `${JSON.stringify({
        provider: 'linkedin',
        source: 'oauth',
        masked: 'AQV…9xYz',
        expires_at: '2027-02-16T00:00:00Z',
        scopes: 'openid profile w_member_social',
      })}\n`,
      stderr: '',
      exitCode: 0,
    },
  });
  const r = await linkedin(['auth', 'status'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify({ ...CLIENT, auth: 'oauth' }) },
  });
  is(r.exitCode, 0, r.stderr);
  is(ex.spawned, [['jerk', 'linkedin', 'get', '--json', ...CREDENTIALS]]);
  is(JSON.parse(r.stdout), {
    mode: 'oauth',
    oauth: {
      clientId: 'app-id',
      hasToken: true,
      tokenExpiry: '2027-02-16T00:00:00Z',
      scopes: 'openid profile w_member_social',
    },
  });
  ok(!r.stdout.includes('AQV'), 'masked token not printed');
  ok(!r.stdout.includes('s3cret'), 'secret not printed');
});

test('auth status reports no token when jerk has no grant', async () => {
  const ex = fakeExec({
    'jerk linkedin': { stdout: '', stderr: 'jerk: linkedin: sign in\n', exitCode: 3 },
  });
  const r = await linkedin(['auth', 'status'], {
    exec: ex,
    files: { [CONFIG]: JSON.stringify(CLIENT) },
  });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout).oauth, {
    clientId: 'app-id',
    hasToken: false,
    tokenExpiry: null,
    scopes: [],
  });
});

test('auth status in session mode runs nothing', async () => {
  const ex = fakeExec();
  const r = await linkedin(['auth', 'status'], { exec: ex });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { mode: 'session', oauth: null });
  is(ex.spawned, []);
});
