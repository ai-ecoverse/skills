import fs from 'node:fs';
import path from 'node:path';
import test, { is } from 'tst';
import * as intentMod from '../scripts/intent.js';
import { engine, TAB, withHome } from './engine.js';

const lib = intentMod.default || intentMod;

test('passthrough: a playwright-cli command and its intent, wherever the options stand', () => {
  is(
    lib.passthrough([
      'screenshot',
      '--tab=AB12',
      '--filename=shot.png',
      '--intent',
      'see the result list',
    ]),
    {
      argv: ['screenshot', '--tab=AB12', '--filename=shot.png'],
      intent: 'see the result list',
    }
  );
  is(lib.passthrough(['--tab=AB12', '--local', 'click', 'e5', '--intent=open it']), {
    argv: ['click', '--tab=AB12', 'e5'],
    intent: 'open it',
  });
  is(lib.passthrough(['click', 'e5']), { argv: ['click', 'e5'], intent: undefined });
  is(lib.passthrough(['--intent', 'click the Search button']), null);
  is(lib.passthrough(['serve']), null);
});

test('passthrough: commands that hold a session open are not run', () => {
  for (const command of ['har-start', 'record', 'eval-attach', 'dialog-hold', 'lease', 'upgrade'])
    is(lib.passthrough([command, '--intent', 'x']), null, command);
});

test('rawTab: the tab a command names, or the one open/tab-new reports', () => {
  is(lib.rawTab(['click', 'e5', '--tab=AB12'], ''), 'AB12');
  is(
    lib.rawTab(
      ['open', 'https://x.example'],
      'Opened https://x.example in new tab [targetId: CD34]'
    ),
    'CD34'
  );
  is(lib.rawTab(['tab-list'], '1: [AB12] https://x "x"'), null);
});

test('a raw command runs as it is and leaves its tab to the next call', async () => {
  await withHome(async ({ state }) => {
    const e = engine({ replies: { eval: { stdout: 'Shop\n', stderr: 'note\n', exitCode: 3 } } });
    is(await e.raw(['eval', `--tab=${TAB}`, 'document.title']), {
      stdout: 'Shop',
      stderr: 'note',
      exitCode: 3,
    });
    is(e.spawned, [['playwright-cli', 'eval', `--tab=${TAB}`, 'document.title']]);
    const file = path.join(state, 'state.json');
    is(JSON.parse(fs.readFileSync(file, 'utf8')).tab, TAB);
    is((fs.statSync(file).mode & 0o777).toString(8), '600');
    is((fs.statSync(state).mode & 0o777).toString(8), '700');
  });
});
