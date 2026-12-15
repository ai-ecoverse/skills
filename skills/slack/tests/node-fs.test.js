import fs from 'node:fs';
import path from 'node:path';
import test, { is } from 'tst';
import { load } from './extract.js';
import { nodeFs } from './node-fs.js';

// slack keeps per-channel "last post" state with Node's fs (fs.promises), which
// slicc-jsh serves (ai-ecoverse/skills#487). Runs the shipped
// rememberLastPostTs / readLastPost.
const SOURCE = fs.readFileSync(path.join(process.cwd(), 'scripts/slack.jsh'), 'utf8');

test('the last post made in a channel round-trips', async () => {
  const vfs = nodeFs();
  const s = load(SOURCE, ['rememberLastPostTs', 'readLastPost', 'lastPostFile', 'ensureStateDir'], {
    fs: vfs,
    STATE_DIR: '/home/u/.local/state/slack',
  });
  await s.rememberLastPostTs('T1', 'C1', '1791442410.765389');
  is(await s.readLastPost('T1', 'C1'), '1791442410.765389');
  is(await s.readLastPost('T1', 'C2'), null);
});
