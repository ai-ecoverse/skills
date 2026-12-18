import { nodeFs } from './node-fs.js';
import { run } from './run.js';

export const HOME = '/home/tester';
export const STATE = `${HOME}/.local/state/linkedin`;
export const HOOK = `${HOME}/.slicc/webhooks/linkedin-comments.json`;
export const ACTIVITY = 'urn:li:activity:7001';
export const COMMENT = 'urn:li:fsd_comment:(7101,urn:li:activity:7001)';
export const PAGE = {
  companyId: '4242',
  companyUrn: 'urn:li:fsd_company:4242',
  companyName: 'Acme',
  auth: 'session',
};
export const PAGE_FILES = { [`${STATE}/config.json`]: JSON.stringify(PAGE) };

export function listBody(comments) {
  return JSON.stringify({
    data: {},
    included: [
      { entityUrn: `urn:li:fsd_socialActivityCounts:${ACTIVITY}`, numComments: comments },
      {
        entityUrn: `urn:li:fsd_update:(${ACTIVITY},MAIN_FEED)`,
        commentary: { text: 'Hello from the page' },
      },
    ],
  });
}

export function commentsBody() {
  return JSON.stringify({
    data: {},
    included: [
      {
        entityUrn: COMMENT,
        commentary: { text: 'Nice work' },
        commenter: { actorUrn: 'urn:li:fsd_profile:ACoAAA1' },
        createdTime: 1760000000000,
      },
      { entityUrn: 'urn:li:fsd_profile:ACoAAA1', firstName: 'Ada', lastName: 'Lovelace' },
    ],
  });
}

export function linkedinTab({ comments = 1 } = {}) {
  const fetches = [];
  return {
    fetches,
    browser: {
      findTab: async () => ({ targetId: 'tab-1' }),
      ensureTab: async () => ({ targetId: 'tab-1' }),
      cookie: async () => '"ajax:123"',
      fetch: async (_tab, url) => {
        fetches.push(url);
        if (url.includes('voyagerFeedDashOrganizationalPageAdminUpdates'))
          return { ok: true, status: 200, body: listBody(comments) };
        if (url.includes('voyagerSocialDashComments'))
          return { ok: true, status: 200, body: commentsBody() };
        return { ok: false, status: 404, body: 'not stubbed' };
      },
    },
  };
}

export function fakeExec(answers = {}) {
  const shell = [];
  const spawned = [];
  const started = [];
  const exec = async (cmd) => {
    shell.push(cmd);
    return { stdout: '', stderr: 'no shell in this test', exitCode: 127 };
  };
  exec.spawn = async (argv) => {
    spawned.push(argv);
    const key = argv.slice(0, 2).join(' ');
    const answer = answers[key];
    if (typeof answer === 'function') return answer(argv);
    return answer || { stdout: '', stderr: '', exitCode: 127 };
  };
  exec.start = (argv) => {
    const chunks = [];
    const entry = { argv, stdin: '' };
    started.push(entry);
    let resolve;
    const done = new Promise((r) => {
      resolve = r;
    });
    return {
      stdin: {
        write: (c) => chunks.push(String(c)),
        end: () => {
          entry.stdin = chunks.join('');
          const key = argv.slice(0, 2).join(' ');
          const answer = answers[key];
          resolve(
            typeof answer === 'function'
              ? answer(argv, entry.stdin)
              : answer || { stdout: '', stderr: '', exitCode: 0 }
          );
        },
      },
      kill: async () => true,
      done,
    };
  };
  return { exec, shell, spawned, started };
}

export function crontab(initial = null) {
  const table = { text: initial };
  return {
    table,
    answers: {
      'crontab -l': () =>
        table.text === null
          ? { stdout: '', stderr: 'no crontab for tester\n', exitCode: 1 }
          : { stdout: table.text, stderr: '', exitCode: 0 },
      'crontab -': (_argv, text) => {
        table.text = text;
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    },
  };
}

export async function linkedin(words, { files = {}, env = {}, exec, tab } = {}) {
  const fs = nodeFs(files);
  const ex = exec || fakeExec();
  const li = tab || linkedinTab();
  const os = { homedir: () => HOME };
  const r = await run('scripts/linkedin.jsh', words, {
    env,
    modules: {
      fs,
      os,
      'sliccy:exec': ex.exec,
      'sliccy:browser': li.browser,
    },
  });
  return { ...r, fs, exec: ex, tab: li };
}

export function json(fs, p) {
  const text = fs.text(p);
  return text === undefined ? undefined : JSON.parse(text);
}
