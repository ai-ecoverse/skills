import test, { is, ok } from 'tst';
import * as intentMod from '../scripts/intent.js';
import { engine, TAB, withHome } from './engine.js';
import { MIXED, PIZZA } from './snapshots.js';

const lib = intentMod.default || intentMod;
const act = (e, intent, extra = {}, state) =>
  e.handle({ intent, tab: TAB, json: true, ...extra }, {}, state && lib.cleanState(state));
const did = (answer) => JSON.parse(answer.stdout || answer.stderr);

test('a renumbered ref keeps the remembered occurrence of a repeated control', async () => {
  const e = engine({ snapshot: MIXED });
  const remembered = { candidates: [{ ref: 'e14', role: 'button', label: 'Buy', k: 2 }] };
  is(did(await act(e, 'click Buy', { ref: 'e14', dryRun: true }, remembered)).ref, 'e16');
});

test('a repeated control is clicked by its own ref, with a real click', async () => {
  const e = engine({ snapshot: MIXED });
  const answer = did(await act(e, 'click Buy for Chair', { ref: 'e16' }));
  is(answer.did, 'clicked button "Buy"');
  is(e.acted(), [['playwright-cli', 'click', `--tab=${TAB}`, 'e16']]);
});

test('uncheck says when the box was already unchecked', async () => {
  const e = engine({
    snapshot: MIXED,
    replies: { uncheck: { stdout: 'e18 already unchecked\n' } },
  });
  const answer = did(await act(e, 'uncheck the Subscribe box', { ref: 'e18' }));
  is(answer.did, 'checkbox "Subscribe" was already unchecked');
  is(e.acted(), [['playwright-cli', 'uncheck', 'e18', `--tab=${TAB}`]]);
});

test('a switch that answers late is not clicked a second time', async () => {
  const e = engine({
    snapshot: MIXED.replace('checkbox "Subscribe"', 'switch "Subscribe"'),
    replies: {
      check: { exitCode: 1, stderr: 'check: element state did not change to true\n' },
    },
  });
  const answer = did(await act(e, 'check the Subscribe switch', { ref: 'e18' }));
  is(answer.did, 'clicked switch "Subscribe"');
  is(
    e.acted().map((argv) => argv[1]),
    ['check']
  );
});

test('select sets the option of a native dropdown, by its text on the page', async () => {
  const e = engine({ snapshot: MIXED });
  const answer = did(await act(e, 'select "small" from the Size dropdown', { ref: 'e11' }));
  is(answer.did, 'selected "Small" in combobox "Size"');
  is(e.acted(), [['playwright-cli', 'select', 'e11', 'Small', `--tab=${TAB}`]]);
});

test('an option the dropdown lacks is an error: playwright-cli would report success', async () => {
  const e = engine({ snapshot: MIXED });
  const answer = await act(e, 'select "Huge" from the Size dropdown', { ref: 'e11' });
  is([answer.exitCode, did(answer).error], [1, 'combobox "Size" has no option "Huge"']);
  is(e.acted(), []);
});

test('an autocomplete gets the value typed, not selected', async () => {
  const snapshot = MIXED.replace(/ {6}- option .*\n/g, '');
  const e = engine({ snapshot });
  const answer = did(await act(e, 'select "Berlin" from the Size dropdown', { ref: 'e11' }));
  ok(
    answer.did.startsWith('typed "Berlin" into combobox "Size" (not a plain dropdown'),
    answer.did
  );
  is(
    e.acted().map((argv) => argv[1]),
    ['click', 'type']
  );
});

test("System 1 can pick a dropdown's option itself", async () => {
  const e = engine({ snapshot: MIXED, probabilities: { 'click:o1': 0.9 } });
  const answer = did(await act(e, 'choose the Small size'));
  is([answer.ref, answer.did], ['o1', 'selected option "Small"']);
  is(e.acted(), [['playwright-cli', 'select', 'e11', 'Small', `--tab=${TAB}`]]);
  ok(e.asked[0].state.includes('[o1] option "Small" for "Size"'), e.asked[0].state);
});

test('keys and scrolling are real input, and scrolling up is not read as an option', async () => {
  const e = engine({ snapshot: MIXED });
  is(did(await act(e, 'press Enter')).did, 'pressed Enter');
  is(did(await act(e, 'scroll up')).did, 'scrolled up');
  is(e.acted(), [
    ['playwright-cli', 'press', 'Enter', `--tab=${TAB}`],
    ['playwright-cli', 'mousemove', `--tab=${TAB}`, '640', '400'],
    ['playwright-cli', 'mousewheel', `--tab=${TAB}`, '--', '0', '-640'],
  ]);
});

const REFUSED = (why) => ({ exitCode: 1, stderr: `slicc: refused: ${why}\n` });

test('a click that opens another page counts as done, and is not repeated', async () => {
  const e = engine({
    replies: {
      click: REFUSED('the page changed while slicc was checking it; try again once it settles'),
      snapshot: [{ stdout: PIZZA }, { stdout: MIXED }],
    },
  });
  const answer = await e.handle({ intent: 'press Submit order', ref: 'e44', tab: TAB });
  is([answer.exitCode, answer.stderr], [0, undefined]);
  const [did, url] = answer.stdout.split('\n');
  is([did, url], ['✓ clicked button "Submit order" [e44]', '  url: http://127.0.0.1:8941/']);
  is(e.acted().length, 1);
});

test('a refused click is an error, and is not repeated either', async () => {
  const e = engine({ snapshot: MIXED, replies: { click: REFUSED("target is on seven's origin") } });
  const answer = await act(e, 'click Buy', { ref: 'e14' });
  is([answer.exitCode, e.acted().length], [1, 1]);
  ok(did(answer).error.includes("target is on seven's origin"), did(answer).error);
});

test('the next call follows a tab the click opened, not one that was there or is another agent’s', async () => {
  const list = (...ids) => ({
    stdout: ids.map((id, i) => `${i + 1}: [${id}] https://x "x"`).join('\n'),
  });
  const follow = async (before, after, born) => {
    const e = engine({
      snapshot: MIXED,
      replies: { 'tab-list': [list(...before), list(...after)] },
      born,
    });
    const answer = await act(e, 'click the new tab link', { ref: 'e29' });
    return [answer.state.tab, did(answer).openedFrom];
  };
  const now = () => Date.now();
  const earlier = () => Date.now() - 60_000;
  is(await follow([TAB], ['CD34', TAB], { CD34: now }), ['CD34', TAB]);
  is(await follow([TAB], ['CD34', TAB], { CD34: earlier }), [TAB, undefined]);
  is(await follow(['EF56'], [TAB, 'EF56'], { [TAB]: now }), [TAB, undefined]);
});

test('a page that cannot be read yet is read again', async () => {
  const later = REFUSED('slicc could not finish checking this target, so it left it alone');
  const e = engine({ replies: { snapshot: [later, later, { stdout: MIXED }] } });
  const answer = await act(e, 'list the buttons');
  is([answer.exitCode, did(answer).items.length], [0, 6]);
  const gone = engine({ snapshot: MIXED, replies: { snapshot: later } });
  const lost = await act(gone, 'list the buttons');
  is([lost.exitCode, gone.spawned.length], [1, 6]);
});

test('an action counts as done even when the page cannot be read after it', async () => {
  const lost = REFUSED("target is on seven's origin");
  const e = engine({ replies: { snapshot: [{ stdout: MIXED }, ...Array(6).fill(lost)] } });
  const answer = await e.handle({ intent: 'click Buy', ref: 'e14', tab: TAB });
  is(answer.exitCode, 0);
  const [did, why] = answer.stdout.split('\n');
  is(did, '✓ clicked button "Buy" [e14]');
  ok(why.startsWith("  done, but what changed can't be read: playwright-cli snapshot failed"), why);
  is(e.acted().length, 1);
});

test('a key or a page change that playwright-cli refuses is an error, not a step done', async () => {
  for (const [command, intent] of [
    ['press', 'press Enter'],
    ['go-back', 'go back'],
    ['snapshot', 'show the page'],
  ]) {
    const e = engine({
      snapshot: MIXED,
      replies: { [command]: { exitCode: 1, stderr: 'refused: no browser' } },
    });
    const answer = await act(e, intent, command === 'snapshot' ? { full: true } : {});
    is(answer.exitCode, 1, command);
    ok(did(answer).error.includes('refused: no browser'), did(answer).error);
  }
});

test('the next call uses the tab and the refs of the last one', async () => {
  await withHome(async () => {
    const e = engine({ snapshot: MIXED, probabilities: { 'click:e14': 0.3, 'click:e16': 0.3 } });
    const first = await e.call({ intent: 'click Buy', tab: TAB }, { local: true });
    ok(first.stdout.startsWith('? not sure which control you mean'), first.stdout);
    const second = await e.call({ intent: 'click Buy', ref: 'e16' }, { local: true });
    ok(second.stdout.startsWith('✓ clicked button "Buy" [e16]'), second.stdout);
    is(e.acted().at(-1), ['playwright-cli', 'click', `--tab=${TAB}`, 'e16']);
  });
});

test('rawTab: --tab ID with a space names the tab too', () => {
  is(lib.rawTab(['click', 'e5', '--tab', 'AB12'], ''), 'AB12');
  is(lib.rawTab(['click', 'e5', '--tab=CD34'], ''), 'CD34');
});
