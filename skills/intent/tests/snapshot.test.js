import test, { is, ok } from 'tst';
import * as intentMod from '../scripts/intent.js';
import * as snapshotMod from '../scripts/snapshot.js';
import { MIXED, PIZZA } from './snapshots.js';

const lib = intentMod.default || intentMod;
const page = snapshotMod.default || snapshotMod;

const shot = page.parseSnapshot(MIXED);
const byRef = (ref) => shot.elements.find((e) => e.token === ref);

test('the page address and title come from the header, and a page without a title has none', () => {
  is([shot.url, shot.title], ['http://127.0.0.1:8941/', 'Test: page']);
  const pizza = page.parseSnapshot(PIZZA);
  is([pizza.url, pizza.title], ['https://httpbin.org/forms/post', '']);
});

test('controls keep their ref, name, box and landmark, whatever YAML quoting their line has', () => {
  is(byRef('e14').box, [89, 162, 39, 21]);
  is(byRef('e4').region, 'navigation');
  is(byRef('e35').region, 'dialog');
  is(byRef('e32').label, "Edit: 'title'");
  is(byRef('e32').value, undefined, "a button's inner text is not its value");
  is(
    shot.elements.filter((e) => e.label === 'Buy').map((e) => e.token),
    ['e14', 'e16']
  );
});

test('a list item is a control only when it is named or can be clicked', () => {
  is(byRef('e13'), undefined);
  const lines = [
    '- list [ref=e1]:',
    '  - listitem [ref=e2]: Plain',
    '  - listitem [ref=e3] [cursor=pointer]: Open me',
    '  - listitem "Named" [ref=e4]',
  ];
  is(
    page.parseSnapshot(lines.join('\n')).elements.map((e) => [e.token, e.label]),
    [
      ['e3', 'Open me'],
      ['e4', 'Named'],
    ]
  );
});

test('a field has its text as value, also below its placeholder; a dropdown the chosen option', () => {
  is([byRef('e9').kind, byRef('e9').value], ['fill', 'Ada -x']);
  is(byRef('e11').value, 'Medium');
  const line = '- searchbox "Search" [ref=e1]: "a: \\"b\\" \\\\ \\x07c"';
  is(page.parseSnapshot(line).elements[0].value, 'a: "b" \\ \x07c');
});

test('the options of a native dropdown are controls that name their dropdown', () => {
  is(byRef('e11').options, ['Small', 'Medium']);
  is(
    shot.elements.filter((e) => e.optionOf).map((e) => [e.token, e.label, e.optionOf, e.context]),
    [
      ['o1', 'Small', 'e11', 'Size'],
      ['o2', 'Medium', 'e11', 'Size'],
    ]
  );
  const custom = ['- combobox "City" [ref=e1]:', '  - option "Berlin" [ref=e2]'].join('\n');
  is(
    page.parseSnapshot(custom).elements.map((e) => [e.token, e.options, e.optionOf]),
    [
      ['e1', undefined, undefined],
      ['e2', undefined, undefined],
    ]
  );
});

test('texts: headings, alerts, cells and inline text, with the row label before its control', () => {
  const said = (role) => shot.texts.filter((t) => t.role === role).map((t) => t.text);
  is(said('heading'), ['Demo "quoted" page: one']);
  is(said('alert'), ['Card declined: try "another"']);
  is(said('row'), [], "an unnamed row is its cells' texts");
  for (const text of ['Lamp', 'Gather catnip', 'April 28, 1906', 'Bottom text'])
    ok(said('text').includes(text), text);
  const named = page.addRowContext(shot.elements, shot.texts);
  is(
    named.filter((e) => e.label === 'Buy').map((e) => e.context),
    ['Lamp', 'Chair']
  );
});

test('segments: a row, a paragraph and inline text are answers, each with a usable ref', () => {
  const segments = lib.textSegments(MIXED);
  const find = (text) => segments.find((s) => s.text === text);
  is(find('Born April 28, 1906')?.ref, 'e22');
  is(find('Price: total $24.99')?.ref, 'e25');
  is(find('Some bold text with a new tab link inside.')?.ref, 'e28');
  is(find('Gather catnip')?.ref, 'e19');
  is(find('Lamp Buy')?.ref, 'e13');
  is(find('Size')?.ref, 'e5', 'loose text has the ref of what holds it');
  is(find('textbox "Name" = "Ada -x"')?.ref, 'e9');
  is(find('combobox "Size" = "Medium"')?.ref, 'e11');
  ok(!segments.some((s) => s.text.includes('/url') || s.text.includes('Full name')));
});

test('what an action changed: the new value, the message, what appeared', () => {
  const before = page.parseSnapshot(
    MIXED.replace('          - text: Ada -x\n', '').replace(/ {4}- alert.*\n/, '')
  );
  const lines = lib.changeLines(page.diffShots(before, shot));
  is(lines, ['textbox "Name" now "Ada -x"', 'message: "Card declined: try "another""']);
});
