import fs from 'node:fs';
import path from 'node:path';
import test, { is } from 'tst';
import { load } from './extract.js';

// slack keeps its state in a per-user directory: $SLACK_STATE_DIR, else
// $XDG_STATE_HOME/slack, else ~/.local/state/slack.
const SOURCE = fs.readFileSync(path.join(process.cwd(), 'scripts/slack.jsh'), 'utf8');

const { stateDir } = load(SOURCE, ['stateDir'], {
  require: () => ({ homedir: () => '/home/fallback' }),
});

test('state lives in a per-user directory', () => {
  is(stateDir({ SLACK_STATE_DIR: '/s', XDG_STATE_HOME: '/x', HOME: '/home/u' }), '/s');
  is(stateDir({ XDG_STATE_HOME: '/x', HOME: '/home/u' }), '/x/slack');
  is(stateDir({ HOME: '/home/u' }), '/home/u/.local/state/slack');
  is(stateDir({}), '/home/fallback/.local/state/slack');
});
