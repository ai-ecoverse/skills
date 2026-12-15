import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { analyzeCommits } from '@semantic-release/commit-analyzer';
import { generateNotes } from '@semantic-release/release-notes-generator';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const quiet = { log() {}, warn() {}, error() {}, success() {} };

async function pluginConfig(name) {
  const {
    plugins = [],
    branches,
    ...shared
  } = JSON.parse(await readFile(join(REPO_ROOT, '.releaserc.json'), 'utf8'));
  const entry = plugins.find((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) === name);
  assert.ok(entry, `.releaserc.json lists ${name}`);
  return { ...shared, ...(Array.isArray(entry) ? entry[1] : {}) };
}

const commit = (message, index = 0) => ({
  hash: `${index + 1}`.padStart(40, 'a'),
  message,
  committerDate: '2026-12-15T12:00:00Z',
});

async function release(message) {
  return analyzeCommits(await pluginConfig('@semantic-release/commit-analyzer'), {
    commits: [commit(message)],
    logger: quiet,
    cwd: REPO_ROOT,
    options: {},
  });
}

async function notes(messages, version) {
  return generateNotes(await pluginConfig('@semantic-release/release-notes-generator'), {
    commits: messages.map(commit),
    lastRelease: { gitTag: 'v1.24.3' },
    nextRelease: { version, gitTag: `v${version}` },
    options: { repositoryUrl: 'https://github.com/ai-ecoverse/skills.git' },
    logger: quiet,
    cwd: REPO_ROOT,
  });
}

const CASES = [
  ['refactor(slack)!: drop SLICC 6 support', 'major'],
  ['feat!: remove the v1 command names', 'major'],
  ['fix(gh)!: require a token for every command', 'major'],
  ['refactor(slack): drop slack-ext\n\nBREAKING CHANGE: use slack instead', 'major'],
  ['refactor(teams): drop teams-ext\n\nBREAKING-CHANGE: use teams instead', 'major'],
  ['feat(search): add --site', 'minor'],
  ['fix(slack): show why a token is missing', 'patch'],
  ['perf(xlsx): stream rows', 'patch'],
  ['fix(deps): update dependency tst to v9.5.1', 'patch'],
  [
    'Revert "feat(search): add --site"\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.',
    'patch',
  ],
  [
    'revert: feat(search): add --site\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.',
    'patch',
  ],
  ['chore(deps): update dependency @ai-ecoverse/slicc-cdp to v2.16.3', null],
  ['ci(release): read ! as a breaking change', null],
  ['refactor(slack): move helpers', null],
  ['docs: fix a typo', null],
];

for (const [message, expected] of CASES) {
  test(`${message.split('\n')[0]} releases ${expected ?? 'nothing'}`, async () => {
    assert.equal(await release(message), expected);
  });
}

test('a breaking header lands in the release notes', async () => {
  const text = await notes(
    [
      'refactor(slack)!: drop SLICC 6 support',
      'chore(deps): update dependency @ai-ecoverse/slicc-cdp to v2.16.3',
    ],
    '2.0.0'
  );
  assert.match(text, /^## \[2\.0\.0\]\(https:\/\/github\.com\/ai-ecoverse\/skills\/compare\//m);
  assert.match(text, /BREAKING CHANGES\n\n\* \*\*slack:\*\* drop SLICC 6 support/);
  assert.doesNotMatch(text, /slicc-cdp/);
});

test('feat, fix, perf and revert keep their sections', async () => {
  const text = await notes(
    [
      'feat(search): add --site',
      'fix(slack): show why a token is missing',
      'perf(xlsx): stream rows',
      'Revert "feat(gh): add --draft"\n\nThis reverts commit 0123456789abcdef0123456789abcdef01234567.',
    ],
    '1.25.0'
  );
  assert.match(text, /### Features\n\n\* \*\*search:\*\* add --site/);
  assert.match(text, /### Bug Fixes\n\n\* \*\*slack:\*\* show why a token is missing/);
  assert.match(text, /### Performance Improvements\n\n\* \*\*xlsx:\*\* stream rows/);
  assert.match(text, /### Reverts\n\n\* Revert "feat\(gh\): add --draft"/);
});
