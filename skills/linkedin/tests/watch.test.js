import test, { is, ok } from 'tst';
import {
  ACTIVITY,
  COMMENT,
  crontab,
  fakeExec,
  HOOK,
  json,
  linkedinTab,
  PAGE_FILES,
  linkedin as run,
  STATE,
} from './fixtures.js';

const linkedin = (words, opts = {}) =>
  run(words, { ...opts, files: { ...PAGE_FILES, ...opts.files } });

const JOB = '# name: linkedin-comment-poll\n*/5 * * * * linkedin watch-poll\n';
const WATCH = {
  webhook: 'linkedin-comments',
  webhookFile: HOOK,
  cronJob: 'linkedin-comment-poll',
  cronInterval: '*/5 * * * *',
  command: 'linkedin watch-poll',
  createdAt: '2026-12-18T00:00:00.000Z',
};

test('watch adds a named crontab job and a cone webhook file, with no shell', async () => {
  const cron = crontab();
  const ex = fakeExec(cron.answers);
  const r = await linkedin(['watch'], { exec: ex });
  is(r.exitCode, 0, r.stderr);
  is(ex.shell, []);
  is(
    ex.started.map((s) => s.argv),
    [['crontab', '-']]
  );
  is(cron.table.text, JOB);
  is(json(r.fs, HOOK), { target: 'cone', message: 'New comment on a LinkedIn company page post' });
  is(json(r.fs, `${STATE}/watch-state.json`).commentCounts, { [ACTIVITY]: 1 });
  is(json(r.fs, `${STATE}/watch-config.json`).cronJob, 'linkedin-comment-poll');
  is(r.fs.modes[STATE], 0o700);
  is(r.fs.modes[`${STATE}/watch-state.json`], 0o600);
  is(r.fs.modes[`${STATE}/watch-config.json`], 0o600);
  is(JSON.parse(r.stdout).webhookFile, HOOK);
});

test('watch --force keeps the other crontab jobs and replaces only its own', async () => {
  const other = 'MAILTO=""\n# name: backup\n@daily agent send cone --lick=cron backup\n';
  const cron = crontab(`${other}# name: linkedin-comment-poll\n*/2 * * * * linkedin watch-poll\n`);
  const ex = fakeExec(cron.answers);
  const r = await linkedin(['watch', '--force', '--interval', '@hourly'], {
    exec: ex,
    files: { [`${STATE}/watch-config.json`]: JSON.stringify(WATCH) },
  });
  is(r.exitCode, 0, r.stderr);
  is(cron.table.text, `${other}# name: linkedin-comment-poll\n@hourly linkedin watch-poll\n`);
});

test('a second watch without --force is refused and changes nothing', async () => {
  const cron = crontab('');
  const ex = fakeExec(cron.answers);
  const r = await linkedin(['watch'], {
    exec: ex,
    files: { [`${STATE}/watch-config.json`]: JSON.stringify(WATCH) },
  });
  is(r.exitCode, 1);
  ok(
    r.stderr.includes('Already watching (webhook: linkedin-comments, cron: linkedin-comment-poll).')
  );
  is(ex.started, []);
  is(r.fs.text(HOOK), undefined);
});

for (const interval of [
  '* * * * * rm -rf ~',
  '*/5 * * * *\n* * * * * rm -rf ~',
  '*/5 * * *',
  '$(id) * * * *',
]) {
  test(`watch refuses the --interval ${JSON.stringify(interval)}`, async () => {
    const cron = crontab('');
    const ex = fakeExec(cron.answers);
    const r = await linkedin(['watch', `--interval=${interval}`], { exec: ex });
    is(r.exitCode, 1);
    ok(r.stderr.includes('Invalid --interval'), r.stderr);
    is(ex.started, []);
    is(ex.shell, []);
    is(r.fs.text(HOOK), undefined);
  });
}

test('watch --scoop is refused: webhook licks always reach the cone', async () => {
  const cron = crontab('');
  const ex = fakeExec(cron.answers);
  const r = await linkedin(['watch', '--scoop=x; echo INJECTED'], { exec: ex });
  is(r.exitCode, 1);
  ok(r.stderr.includes('--scoop is gone; webhook licks always go to the cone'), r.stderr);
  is(ex.shell, []);
  is(ex.spawned, []);
  is(ex.started, []);
});

test('watch leaves no webhook file behind when the crontab cannot be installed', async () => {
  const cron = crontab('');
  const ex = fakeExec({
    ...cron.answers,
    'crontab -': () => ({ stdout: '', stderr: 'crontab: errors in crontab file', exitCode: 1 }),
  });
  const r = await linkedin(['watch'], { exec: ex });
  is(r.exitCode, 1);
  ok(r.stderr.includes('crontab - failed: crontab: errors in crontab file'), r.stderr);
  is(r.fs.text(HOOK), undefined);
  is(r.fs.text(`${STATE}/watch-config.json`), undefined);
});

function pollFiles(count) {
  return {
    [`${STATE}/watch-config.json`]: JSON.stringify(WATCH),
    [`${STATE}/watch-state.json`]: JSON.stringify({
      commentCounts: { [ACTIVITY]: count },
      lastCheck: null,
    }),
  };
}

const DATA = {
  activityUrn: ACTIVITY,
  postText: 'Hello from the page',
  postUrl: `https://www.linkedin.com/feed/update/${ACTIVITY}`,
  commentText: 'Nice work',
  commenter: 'Ada Lovelace',
  commentUrn: COMMENT,
};

test('watch-poll hands each new comment to the cone through agent send, as argv', async () => {
  const ex = fakeExec({ 'agent send': { stdout: '', stderr: '', exitCode: 0 } });
  const r = await linkedin(['watch-poll'], { exec: ex, files: pollFiles(0) });
  is(r.exitCode, 0, r.stderr);
  is(ex.shell, []);
  is(ex.spawned, [
    [
      'agent',
      'send',
      'cone',
      '--lick=webhook',
      '--source',
      'linkedin-comments',
      JSON.stringify({ eventId: `linkedin-comment:${COMMENT}`, name: 'new-comment', data: DATA }),
    ],
  ]);
  is(json(r.fs, `${STATE}/watch-state.json`).commentCounts, { [ACTIVITY]: 1 });
  is(JSON.parse(r.stdout).newComments, 1);
});

test('watch-poll sends nothing when no comment is new', async () => {
  const ex = fakeExec({ 'agent send': { stdout: '', stderr: '', exitCode: 0 } });
  const r = await linkedin(['watch-poll'], { exec: ex, files: pollFiles(1) });
  is(r.exitCode, 0, r.stderr);
  is(ex.spawned, []);
});

test('watch-poll keeps the count of a post whose comment was not delivered, and exits 1', async () => {
  const ex = fakeExec({
    'agent send': { stdout: '', stderr: 'there is no webhook linkedin-comments', exitCode: 1 },
  });
  const r = await linkedin(['watch-poll'], { exec: ex, files: pollFiles(0) });
  is(r.exitCode, 1);
  ok(r.stderr.includes('agent send failed for linkedin-comment:'), r.stderr);
  is(json(r.fs, `${STATE}/watch-state.json`).commentCounts, { [ACTIVITY]: 0 });
  is(JSON.parse(r.stdout).failed, 1);
});

test('watch-poll keeps the count of a post whose comments could not be fetched, and exits 1', async () => {
  const tab = linkedinTab();
  const list = tab.browser.fetch;
  tab.browser.fetch = async (t, url) =>
    url.includes('voyagerSocialDashComments')
      ? { ok: false, status: 500, body: 'busy' }
      : list(t, url);
  const ex = fakeExec({ 'agent send': { stdout: '', stderr: '', exitCode: 0 } });
  const r = await linkedin(['watch-poll'], { exec: ex, tab, files: pollFiles(0) });
  is(r.exitCode, 1);
  ok(
    r.stderr.includes('Failed to fetch comments for urn:li:activity:7001: API error 500'),
    r.stderr
  );
  is(ex.spawned, []);
  is(json(r.fs, `${STATE}/watch-state.json`).commentCounts, { [ACTIVITY]: 0 });
});

test('watch-poll without a watch does nothing', async () => {
  const ex = fakeExec();
  const r = await linkedin(['watch-poll'], { exec: ex, tab: linkedinTab() });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), { skipped: true, reason: 'no watch configured' });
  is(ex.spawned, []);
  is(r.tab.fetches, []);
});

test('unwatch removes its crontab job, the webhook file and the watch state', async () => {
  const other = '# name: backup\n@daily agent send cone --lick=cron backup\n';
  const cron = crontab(`${other}${JOB}`);
  const ex = fakeExec(cron.answers);
  const r = await linkedin(['unwatch'], {
    exec: ex,
    files: { ...pollFiles(1), [HOOK]: '{"target":"cone"}' },
  });
  is(r.exitCode, 0, r.stderr);
  is(ex.shell, []);
  is(cron.table.text, other);
  is(r.fs.text(HOOK), undefined);
  is(r.fs.text(`${STATE}/watch-config.json`), undefined);
  is(r.fs.text(`${STATE}/watch-state.json`), undefined);
  is(JSON.parse(r.stdout).stopped, true);
});

test('watches reads the watch from the state folder', async () => {
  const r = await linkedin(['watches'], { files: pollFiles(1) });
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), {
    config: WATCH,
    state: { lastCheck: null, trackedPosts: 1 },
  });
});
