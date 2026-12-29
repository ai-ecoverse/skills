import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { run } from './run.js';

const GUID = '0f2c1d3e-aaaa-bbbb-cccc-0123456789ab';
const FIELD = '1a2b3c4d-aaaa-bbbb-cccc-0123456789ab';
const TOKEN = 'csrf-token-value';

const CFP = {
  pairs: [
    ['__RequestVerificationToken', TOKEN],
    ['Event.Id', '25004'],
    ['Session.Title', ''],
    ['Session.Description', ''],
    ['User.Bio', 'bio'],
    [`Fields.CustomFields[${FIELD}].Id`, '777'],
    [`Fields.CustomFields[${FIELD}].ValueTagIds`, ''],
  ],
  fields: {
    [FIELD]: {
      id: '777',
      signature: 'sig',
      fieldType: 'Tag',
      options: { talk: '11', panel: '12' },
    },
  },
  token: TOKEN,
  eventId: '25004',
};
const PROFILE = {
  pairs: [
    ['__RequestVerificationToken', TOKEN],
    ['User.ProfilePicture', 'old.png'],
    ['User.Bio', 'bio'],
  ],
  token: TOKEN,
};

function site({ get = {}, post = {}, href = 'https://sessionize.com/conf-2027/' } = {}) {
  const posts = [];
  const uploads = [];
  const pageFetch = async (url, init) => {
    const file = init.body.get('file');
    const bytes = Buffer.from(await file.arrayBuffer());
    uploads.push({ url, name: file.name, type: file.type, bytes });
    return { status: 200, text: async () => '{"filename":"srv.png"}' };
  };
  const inPage = (fn) => new Function('fetch', `return (${fn.toString()})()`)(pageFetch);
  return {
    posts,
    uploads,
    browser: {
      findTab: async () => ({ targetId: 'T1' }),
      fetch: async (_tab, url, opts) => {
        if (opts.method === 'GET') return { status: 200, url, body: '', ...get[url] };
        posts.push({ url, body: new URLSearchParams(opts.body), headers: opts.headers });
        return { status: 200, url, ...post[url] };
      },
      eval: async (_tab, source) => {
        if (source === 'location.href') return href;
        return source.includes('User.ProfilePicture') ? PROFILE : CFP;
      },
      evalAsync: async (_tab, fn) => JSON.parse(await inPage(fn)),
    },
  };
}

const sessionize = (words, s) =>
  run('scripts/sessionize.jsh', words, { modules: { 'sliccy:browser': s.browser, fs } });

const SESSIONS = `
<a class="font-bold" href="/app/speaker/session/profile/edit/${GUID}">Agents &amp; Edges</a>
<a href="/app/speaker/event/details/42">Conf 2027</a><small> May 2027 </small>
<a class="font-bold" href="/app/speaker/session/profile/edit/${GUID}">Edit</a>`;

test('sessions --json lists each session once', async () => {
  const s = site({ get: { '/app/speaker/sessions': { body: SESSIONS } } });
  const r = await sessionize(['sessions', '--json'], s);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), [
    {
      guid: GUID,
      title: 'Agents & Edges',
      event: 'Conf 2027',
      eventId: '42',
      date: 'May 2027',
      status: '',
    },
  ]);
});

test('an HTTP error is a failure, not an empty session list', async () => {
  const s = site({ get: { '/app/speaker/sessions': { status: 503, body: 'down' } } });
  const r = await sessionize(['sessions', '--json'], s);
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr, 'Error: sessionize.com returned HTTP 503 for /app/speaker/sessions.\n');
});

test('a login redirect and a missing tab end the command with what to do', async () => {
  const login = { url: 'https://sessionize.com/app/login', body: '' };
  const out = await sessionize(['sessions'], site({ get: { '/app/speaker/sessions': login } }));
  is(out.exitCode, 1);
  ok(out.stderr.includes('Log in at https://sessionize.com'), out.stderr);
  is(out.stdout, '');
  const noTab = await sessionize(['sessions'], { browser: { findTab: async () => null } });
  is(noTab.exitCode, 1);
  ok(noTab.stderr.includes('No sessionize.com tab found'), noTab.stderr);
});

test('events --json and show --json print JSON', async () => {
  const events = await sessionize(['events', '--json'], { browser: {} });
  is(events.exitCode, 0, events.stderr);
  is(JSON.parse(events.stdout).listEndpoint, null);
  const html = `<input type="hidden" name="Event.Id" value="25004">
    <input type="hidden" name="__RequestVerificationToken" value="${TOKEN}">
    <input type="hidden" name="Fields.CustomFields[${FIELD}].Id" value="777">
    <input type="hidden" name="Fields.CustomFields[${FIELD}].FieldType" value="Tag">
    <select name="Fields.CustomFields[${FIELD}].ValueTagIds"><option value="11">Talk</option></select>`;
  const s = site({ get: { '/conf-2027/': { body: html } } });
  const show = await sessionize(['show', 'conf-2027', '--json'], s);
  is(show.exitCode, 0, show.stderr);
  is(JSON.parse(show.stdout), {
    slug: 'conf-2027',
    eventId: '25004',
    hasRequestVerificationToken: true,
    hasFormexVerification: false,
    fields: [{ guid: FIELD, id: '777', fieldType: 'Tag', options: { talk: '11' } }],
  });
});

const TALK = ['submit', 'conf-2027', '--title', 'Agents — edges', '--tag-id', '777=Talk'];

test('submit posts the round-tripped form with the overlays', async () => {
  const accepted = { body: { RedirectTo: '/conf-2027/', ValidationErrors: null } };
  const s = site({ post: { '/submission/conf-2027': accepted } });
  const r = await sessionize([...TALK, '--consent', '--json'], s);
  is(r.exitCode, 0, r.stderr);
  is(s.posts.length, 1);
  const { url, body, headers } = s.posts[0];
  is(url, '/submission/conf-2027');
  is(headers['X-FormEx'], '1');
  is(body.get('Session.Title'), 'Agents — edges');
  is(body.get(`Fields.CustomFields[${FIELD}].ValueTagIds`), '11');
  is(body.get('__RequestVerificationToken'), TOKEN);
  is(body.get('User.Bio'), 'bio');
  is(body.get('Consent'), 'true');
  is(body.getAll('_charset_'), ['utf-8']);
});

test('submit --dry-run --json reports the overlays, posts nothing and keeps the token out', async () => {
  const s = site();
  const r = await sessionize([...TALK, '--dry-run', '--json'], s);
  is(r.exitCode, 0, r.stderr);
  is(s.posts, []);
  const doc = JSON.parse(r.stdout);
  is(doc.path, '/submission/conf-2027');
  ok(doc.notable.some((p) => p.name === 'Session.Title' && p.value === 'Agents — edges'));
  ok(!r.stdout.includes(TOKEN));
});

test('a refused submit fails with and without --json', async () => {
  const errors = { ValidationErrors: { 'User.Bio': 'too short' } };
  const cases = [
    [[], { body: errors }, 2],
    [[], { status: 500, body: '<html>oops</html>' }, 1],
    [['--draft'], { status: 404, body: '<html>gone</html>' }, 1],
    [['--draft'], { status: 200, body: '<html>login</html>' }, 1],
  ];
  for (const [flags, answer, code] of cases) {
    for (const json of [[], ['--json']]) {
      const s = site({ post: { '/submission/conf-2027': answer, '/submission-draft': answer } });
      const r = await sessionize([...TALK, ...flags, ...json], s);
      is(r.exitCode, code, `${[...flags, ...json].join(' ')} ${JSON.stringify(answer)}`);
      if (!json.length) is(r.stdout, '');
      else if (typeof answer.body === 'object') is(JSON.parse(r.stdout), answer.body);
      else is(JSON.parse(r.stdout), { status: answer.status, response: answer.body });
    }
  }
});

test('an unknown tag value is refused before anything is posted', async () => {
  const s = site();
  const r = await sessionize(['submit', 'conf-2027', '--tag-id', '777=Keynote'], s);
  is(r.exitCode, 1);
  ok(r.stderr.includes('Valid options: talk, panel'), r.stderr);
  is(s.posts, []);
});

test('archive posts the GUID, and a refusal exits 1 in --json mode too', async () => {
  const good = site({ post: { '/app/speaker/to-archive': { body: { ok: true } } } });
  const r = await sessionize(['archive', GUID, '--json'], good);
  is(r.exitCode, 0, r.stderr);
  is(
    [...good.posts[0].body],
    [
      ['isArchived', 'true'],
      ['sessionId', GUID],
    ]
  );
  const refused = site({ post: { '/app/speaker/to-archive': { status: 500, body: 'boom' } } });
  const bad = await sessionize(['unarchive', GUID, '--json'], refused);
  is(bad.exitCode, 1);
  is(JSON.parse(bad.stdout).status, 500);
});

test('photo uploads the exact file bytes, then saves the profile', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessionize-'));
  try {
    const file = path.join(dir, "it's me.png");
    const bytes = Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256));
    fs.writeFileSync(file, bytes);
    const s = site({
      href: 'https://sessionize.com/app/speaker/profile',
      post: { '/app/speaker/profile': { body: { ValidationErrors: null } } },
    });
    const dry = await sessionize(['photo', file, '--dry-run', '--json'], s);
    is(dry.exitCode, 0, dry.stderr);
    is(JSON.parse(dry.stdout).overlaid['User.ProfilePicture'], 'srv.png');
    is(s.posts, []);
    const r = await sessionize(['photo', file], s);
    is(r.exitCode, 0, r.stderr);
    is(s.uploads[1].name, "it's me.png");
    is(s.uploads[1].type, 'image/png');
    ok(s.uploads[1].bytes.equals(bytes));
    is(s.posts[0].body.get('User.ProfilePicture'), 'srv.png');
    is(s.posts[0].body.get('User.ProfilePicturePreview'), "it's me.png");
    is(s.posts[0].body.get('User.Bio'), 'bio');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('photo with an unreadable file uploads nothing', async () => {
  const s = site();
  const r = await sessionize(['photo', '/nowhere/me.png', '--json'], s);
  is(r.exitCode, 1);
  is(r.stderr, 'Error: image file not found or unreadable: /nowhere/me.png\n');
  is(s.uploads, []);
});
