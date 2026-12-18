import fs from 'node:fs';
import path from 'node:path';
import test, { is } from 'tst';
import { load } from './extract.js';
import { nodeFs } from './node-fs.js';

const SOURCE = fs.readFileSync(path.join(process.cwd(), 'scripts/linkedin.jsh'), 'utf8');
const STATE_DIR = '/home/tester/.local/state/linkedin';
const FILE = `${STATE_DIR}/watch-state.json`;

function saver(vfs) {
  return load(SOURCE, ['saveWatchState', 'writePrivateFile', 'ensureStateDir'], {
    fs: vfs,
    STATE_DIR,
    WATCH_STATE_FILE: FILE,
  });
}

test('watch state is saved through fs.promises, 0600 in a 0700 folder', async () => {
  const vfs = nodeFs();
  await saver(vfs).saveWatchState({ commentCounts: { 'urn:li:activity:1': 2 } });
  is(JSON.parse(vfs.text(FILE)), { commentCounts: { 'urn:li:activity:1': 2 } });
  is(vfs.modes[FILE], 0o600);
  is(vfs.modes[STATE_DIR], 0o700);
  is(Object.keys(vfs.files), [FILE]);
});

test('saving over an existing state file leaves it private', async () => {
  const vfs = nodeFs({ [FILE]: '{}' });
  vfs.modes[FILE] = 0o644;
  await saver(vfs).saveWatchState({ commentCounts: {} });
  is(vfs.modes[FILE], 0o600);
  is(vfs.modes[STATE_DIR], 0o700);
});
