import test, { is, ok } from 'tst';
import { withWorld } from './world.js';

const HUB = 'https://huggingface.co/ai-ecoverse/cua-s1.js/resolve/main/cua-s1-forms';
const manifest = (sha256 = 'sha:graph') =>
  JSON.stringify({ model: 'old', shared_options: { model: 'g.onnx', bytes: 5, sha256 } });
const hub = { [`${HUB}/manifest.json`]: manifest(), [`${HUB}/g.onnx`]: 'graph' };

const SNAPSHOT = `### Page
- Page URL: http://127.0.0.1/form
- Page Title: Clinic - Google Chrome
### Snapshot
- generic [active] [ref=e1]:
  - textbox "Phone" [ref=e3]
  - 'textbox "Notes: any" [ref=e4]': "a: b"
  - textbox "Phone" [ref=e5]: "42"
  - checkbox "News" [checked] [ref=e6]
  - button "Submit" [ref=e7]
`;

class CuaS1 {
  constructor(parts) {
    CuaS1.last = parts;
  }

  async plan(title, elements, _entities, options) {
    CuaS1.asked = { title, options };
    const decide = (element, action) => ({
      element,
      action,
      probability: 0.9,
      entityIndex: action === 'fill' ? 0 : null,
    });
    const decisions = elements.map((e) => decide(e, e.token === 'e5' ? 'fill' : 'skip'));
    return { decisions, actions: decisions.filter((d) => d.action !== 'skip') };
  }
}

const library = {
  CuaS1,
  extractEntities: (text) =>
    text
      .trim()
      .split('\n')
      .map((line) => {
        const [label, value] = line.split(': ');
        return { label, value };
      }),
};
const cua = (world, ...words) => world.run('cua-s1', words, { '@ai-ecoverse/cua-s1.js': library });

test('elements prints the fields of a snapshot from stdin', async () => {
  await withWorld({ stdin: SNAPSHOT }, async (world) => {
    const r = await cua(world, 'elements', '--snapshot', '-', '--json');
    is(r.exitCode, 0, r.stderr);
    const form = JSON.parse(r.stdout);
    is(form.title, 'Clinic');
    is(
      form.elements.map((e) => [e.token, e.role, e.label, e.value ?? e.checked ?? null]),
      [
        ['e3', 'Edit', 'Phone', null],
        ['e4', 'Edit', 'Notes: any', 'a: b'],
        ['e5', 'Edit', 'Phone', '42'],
        ['e6', 'CheckBox', 'News', true],
        ['e7', 'Button', 'Submit', null],
      ]
    );
  });
});

test('plan runs the verified graph, and its JSON becomes lines that find each field again', async () => {
  await withWorld({ hub, stdin: 'Tel: --submit' }, async (world) => {
    const snapshot = world.file('form.txt', SNAPSHOT);
    const r = await cua(world, 'plan', '--snapshot', snapshot, '--allow-submit', '--json');
    is(r.exitCode, 0, r.stderr);
    is(CuaS1.asked, { title: 'Clinic', options: { minConfidence: 0.5, allowSubmit: true } });
    is(CuaS1.last.sharedOptions, true);
    is(world.loaded, ['wasm']);
    const plan = JSON.parse(r.stdout);
    is([plan.allowSubmit, plan.actions.map((a) => a.token)], [true, ['e5']]);
    const file = world.file('plan.json', r.stdout);
    const lines = await cua(world, 'commands', '--plan', file, '--tab', 'T1');
    const line =
      'ref=$(playwright-cli snapshot --tab=T1 | cua-s1 ref --nth 2/2 -- Edit Phone) && playwright-cli fill --tab=T1 -- "$ref" --submit';
    is(lines.stdout, `${line}\n`);
    const json = await cua(world, 'commands', '--plan', file, '--tab', 'T1', '--json');
    is(JSON.parse(json.stdout), [line]);
  });
});

test('a graph that does not match its manifest is not run', async () => {
  const bad = { ...hub, [`${HUB}/manifest.json`]: manifest('sha:other') };
  await withWorld({ hub: bad, stdin: 'Tel: 1' }, async (world) => {
    const snapshot = world.file('form.txt', SNAPSHOT);
    const r = await cua(world, 'plan', '--snapshot', snapshot, '--json');
    is([r.exitCode, r.stdout, world.loaded], [1, '', []]);
    ok(r.stderr.includes(`does not match its manifest: delete ${world.cache('cua-s1-forms')}`));
  });
});

test('ref names the field in a new snapshot, and fails when the page changed', async () => {
  await withWorld({ stdin: SNAPSHOT.replace('e4', 'e9') }, async (world) => {
    is((await cua(world, 'ref', '--', 'Edit', 'Notes: any')).stdout, 'e9\n');
    is((await cua(world, 'ref', '--nth', '2/2', '--', 'Edit', 'Phone')).stdout, 'e5\n');
    is(JSON.parse((await cua(world, 'ref', 'Button', 'Submit', '--json')).stdout), { ref: 'e7' });
    for (const words of [
      ['Edit', 'Phone'],
      ['Edit', 'Gone', '--json'],
      ['Button', 'Phone'],
      ['Edit'],
      ['Edit', 'Phone', '--nth', '3/2'],
    ]) {
      const r = await cua(world, 'ref', ...words);
      is([r.exitCode, r.stdout], [1, ''], words.join(' '));
    }
  });
});

test('bad input fails before anything is downloaded', async () => {
  for (const [words, stdin, message] of [
    [['elements'], undefined, '--snapshot is required'],
    [['plan', '--document', 'x'], undefined, 'pass --snapshot or --elements'],
    [['plan', '--snapshot', '-'], SNAPSHOT, 'cannot both come from stdin'],
    [['plan', '--snapshot', 'FORM'], undefined, 'give the document'],
    [['plan', '--snapshot', 'FORM', '--min-confidence', '2'], 'a: b', '--min-confidence must be'],
    [['plan', '--snapshot', 'EMPTY', '--json'], 'a: b', 'no text fields'],
    [['commands', '--plan', 'EMPTY', '--tab', 'T', '--json'], undefined, 'plan is not JSON'],
    [['commands', '--plan', 'EMPTY'], undefined, '--tab is required'],
    [['plan', 'extra'], undefined, 'unexpected argument: extra'],
    [['bogus'], undefined, 'unknown command: bogus'],
  ]) {
    await withWorld({ hub, stdin }, async (world) => {
      const names = { FORM: world.file('f', SNAPSHOT), EMPTY: world.file('e', '- link "x"') };
      const r = await cua(world, ...words.map((word) => names[word] ?? word));
      is([r.exitCode, r.stdout, world.requests], [1, '', []], words.join(' '));
      ok(r.stderr.startsWith('cua-s1: ') && r.stderr.includes(message), r.stderr);
    });
  }
});
