import test, { is, ok } from 'tst';
import { run } from './run.js';

const TOKEN = 'tok-garmin-secret-123';

function api(routes = {}) {
  const clients = [];
  const calls = [];
  const http = {
    client: (cfg) => {
      clients.push(cfg);
      return {
        get: async (path) => {
          calls.push(path);
          const answer = routes[path];
          if (answer === undefined) {
            const err = new Error(`HTTP 404 Not Found ${cfg.baseUrl}${path}`);
            err.status = 404;
            throw err;
          }
          if (answer instanceof Error) throw answer;
          return answer;
        },
      };
    },
  };
  return { clients, calls, http };
}

function broker({ token = TOKEN, error } = {}) {
  const asked = [];
  const skill = {
    token: async (id) => {
      asked.push(id);
      if (error) throw error;
      return `${token}\n`;
    },
    config: async () => {
      throw new Error('skill.config() must not be used');
    },
  };
  return { asked, skill };
}

function spawner(result) {
  const spawned = [];
  const exec = {
    spawn: async (argv) => {
      spawned.push(argv);
      return { stdout: '', stderr: '', exitCode: 0, ...result };
    },
  };
  return { spawned, exec };
}

const garmin = (words, { http, skill, exec, env } = {}) =>
  run('scripts/garmin.jsh', words, {
    env,
    modules: {
      'sliccy:http': http || api().http,
      'sliccy:skill': skill || broker().skill,
      'sliccy:exec': exec || spawner().exec,
      'sliccy:fmt': {
        col: (s, w) => String(s ?? '').padEnd(w),
        trunc: (s) => String(s ?? ''),
        date: () => '2026-01-01',
      },
    },
  });

const LIST = '/activitylist-service/activities/search/activities?limit=5&start=10';
const RUN = {
  activityName: 'Morning Run',
  startTimeLocal: '2026-01-01 07:00:00',
  activityType: { typeKey: 'running' },
  distance: 10000,
  duration: 3000,
  elevationGain: 42,
};

test('activities gets its bearer token from jerk through skill.token("garmin")', async () => {
  const a = api({ [LIST]: [RUN] });
  const b = broker();
  const r = await garmin(['activities', '--limit', '5', '--start', '10'], {
    http: a.http,
    skill: b.skill,
  });
  is(r.exitCode, 0);
  is(b.asked, ['garmin']);
  is(a.calls, [LIST]);
  is(a.clients.length, 1);
  is(a.clients[0].baseUrl, 'https://connectapi.garmin.com');
  is(a.clients[0].headers, {
    Authorization: `Bearer ${TOKEN}`,
    Accept: 'application/json',
    NK: 'NT',
  });
  is(a.clients[0].retry, { on: [429, 503], maxAttempts: 3 });
  ok(r.stdout.includes('Morning Run'));
  ok(r.stdout.includes('10.00 km'));
  ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN), 'the token is never printed');
});

test('GARMIN_TOKEN wins over jerk', async () => {
  const a = api({ [LIST]: [] });
  const b = broker();
  const r = await garmin(['activities', '--limit', '5', '--start', '10'], {
    http: a.http,
    skill: b.skill,
    env: { GARMIN_TOKEN: ' env-token ' },
  });
  is(r.exitCode, 0);
  is(b.asked, []);
  is(a.clients[0].headers.Authorization, 'Bearer env-token');
  is(r.stdout, 'No activities found.\n');
});

test('without a jerk grant the command says to run garmin login', async () => {
  const error = new Error("skill.token('garmin'): jerk: garmin: sign in with jerk garmin create");
  error.exitCode = 3;
  const a = api();
  const r = await garmin(['devices'], { http: a.http, skill: broker({ error }).skill });
  is(r.exitCode, 1);
  is(r.stderr, 'garmin: Not logged in. Run: garmin login (or set GARMIN_TOKEN)\n');
  is(r.stdout, '');
  is(a.clients.length, 0);
});

test('any other jerk failure is reported once, with the way out', async () => {
  const error = new Error("skill.token('garmin'): jerk: garmin: refresh failed: 500");
  error.exitCode = 1;
  const r = await garmin(['devices'], { skill: broker({ error }).skill });
  is(r.exitCode, 1);
  is(
    r.stderr,
    "garmin: Could not get a Garmin token: skill.token('garmin'): jerk: garmin: refresh failed: 500\n" +
      'Run: garmin login (or set GARMIN_TOKEN)\n'
  );
});

test('an empty token from jerk is not sent', async () => {
  const a = api();
  const r = await garmin(['devices'], { http: a.http, skill: broker({ token: '' }).skill });
  is(r.exitCode, 1);
  is(r.stderr, 'garmin: Not logged in. Run: garmin login (or set GARMIN_TOKEN)\n');
  is(a.clients.length, 0);
});

test('login runs jerk garmin create and prints no token', async () => {
  const s = spawner({ stdout: 'garmin: signed in\n' });
  const b = broker();
  const r = await garmin(['login'], { exec: s.exec, skill: b.skill });
  is(r.exitCode, 0);
  is(s.spawned, [['jerk', 'garmin', 'create']]);
  is(b.asked, []);
  ok(r.stdout.includes('✓ Logged in to Garmin Connect'));
  ok(r.stdout.includes('  garmin: signed in\n'));
});

test('a failed jerk sign-in ends login with jerk’s message', async () => {
  const s = spawner({ exitCode: 4, stderr: 'jerk: garmin: no browser\n' });
  const r = await garmin(['login'], { exec: s.exec });
  is(r.exitCode, 1);
  is(r.stderr, 'garmin: jerk garmin create failed:\njerk: garmin: no browser\n');
  ok(!r.stdout.includes('Logged in'));
});

test('profile resolves the signed-in user instead of a stored GUID', async () => {
  const a = api({
    '/userprofile-service/socialProfile': { userProfileId: 4242, displayName: 'runner' },
    '/userprofile-service/socialProfile/4242': {
      displayName: 'runner',
      firstName: 'Ada',
      lastName: 'L',
    },
    '/userprofile-service/userprofile/personal-information/4242': {
      biometricProfile: { height: 170, weight: 60000 },
    },
  });
  const r = await garmin(['profile', '--json'], { http: a.http });
  is(r.exitCode, 0);
  is(a.calls, [
    '/userprofile-service/socialProfile',
    '/userprofile-service/socialProfile/4242',
    '/userprofile-service/userprofile/personal-information/4242',
  ]);
  is(JSON.parse(r.stdout), {
    social: { displayName: 'runner', firstName: 'Ada', lastName: 'L' },
    personal: { biometricProfile: { height: 170, weight: 60000 } },
  });
});

test('profile falls back to the display name when there is no profile id', async () => {
  const a = api({
    '/userprofile-service/socialProfile': { displayName: 'runner' },
    '/userprofile-service/socialProfile/runner': { displayName: 'runner' },
  });
  const r = await garmin(['profile'], { http: a.http });
  is(r.exitCode, 0);
  is(a.calls[1], '/userprofile-service/socialProfile/runner');
  ok(r.stdout.includes('GUID:'));
  ok(r.stdout.includes('runner'));
});

test('profile dies when the user cannot be resolved', async () => {
  const a = api({ '/userprofile-service/socialProfile': {} });
  const r = await garmin(['profile'], { http: a.http });
  is(r.exitCode, 1);
  is(r.stderr, 'garmin: Could not resolve your Garmin profile. Run: garmin login\n');
  is(a.calls, ['/userprofile-service/socialProfile']);
});

test('a 401 from connectapi says to sign in again', async () => {
  const err = new Error('HTTP 401 Unauthorized');
  err.status = 401;
  const a = api({ '/device-service/deviceregistration/devices': err });
  const r = await garmin(['devices'], { http: a.http });
  is(r.exitCode, 1);
  is(
    r.stderr,
    'garmin: Authentication error (401). Run: garmin login (or set a fresh GARMIN_TOKEN)\n'
  );
});

test('activity without an id dies with its usage line and asks for no token', async () => {
  const b = broker();
  const r = await garmin(['activity'], { skill: b.skill });
  is(r.exitCode, 1);
  is(r.stderr, 'garmin: Usage: garmin activity <id>\n');
  is(b.asked, []);
});

test('an unknown command dies once', async () => {
  const r = await garmin(['nope']);
  is(r.exitCode, 1);
  is(r.stderr, 'garmin: Unknown command: nope\nRun: garmin --help\n');
});

test('--help needs no token', async () => {
  const b = broker();
  const r = await garmin(['--help'], { skill: b.skill });
  is(r.exitCode, 0);
  is(b.asked, []);
  ok(r.stdout.includes('jerk garmin create'));
  ok(!r.stdout.includes('skill config'));
});
