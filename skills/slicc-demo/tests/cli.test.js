import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';
import { home, run, SKILL } from './run.js';

const template = fs.readFileSync(path.join(SKILL, 'templates/slicc-demo.shtml'), 'utf8');

test('install writes the panel once and keeps the text it shows', async () => {
  const { dir, panel } = home();
  const file = path.join(panel, 'slicc-demo.shtml');
  const first = await run(dir, ['install'], { flags: { json: true } });
  is(JSON.parse(first.stdout), { panel: file, changed: true });
  is(fs.readFileSync(file, 'utf8'), template);
  await run(dir, ['detail', 'Cone', 'hello']);
  const again = await run(dir, ['install'], { flags: { json: true } });
  is(JSON.parse(again.stdout).changed, false);
  is(fs.readdirSync(panel).sort(), ['detail.json', 'slicc-demo.shtml']);
  fs.writeFileSync(file, 'old');
  await run(dir, ['install']);
  is(fs.readFileSync(file, 'utf8'), template);
  fs.rmSync(dir, { recursive: true });
});

test('detail stores the topic as the panel spells it, the text and the tags', async () => {
  const { dir, panel } = home();
  const saved = () => JSON.parse(fs.readFileSync(path.join(panel, 'detail.json'), 'utf8'));
  await run(dir, ['install']);
  await run(dir, ['detail', 'secret sauce'], {
    flags: { tag: ['a', 'b'] },
    stdin: '\nOne "quoted" **line**\n\nTwo\n',
  });
  const first = saved();
  is(
    [first.topic, first.detail, first.tags],
    ['Secret Sauce', 'One "quoted" **line**\n\nTwo', ['a', 'b']]
  );
  await run(dir, ['detail', 'Wildcard', 'given'], { flags: { tag: 'one' }, stdin: 'unused' });
  const second = saved();
  is([second.topic, second.detail, second.tags], ['Wildcard', 'given', ['one']]);
  ok(first.id !== second.id);
  fs.rmSync(dir, { recursive: true });
});

test('detail refuses what the panel could not show', async () => {
  const { dir, panel } = home();
  const refused = async (words, options) => {
    const { exitCode, stderr } = await run(dir, words, options);
    is(exitCode, 1, words.join(' '));
    return stderr;
  };
  ok((await refused(['detail', 'Cone', 'hi'])).includes('slicc-demo install'));
  await run(dir, ['install']);
  ok((await refused(['detail', 'Electron App', 'hi'])).includes('Linked Computer'));
  await refused(['detail']);
  await refused(['detail', 'Cone'], { stdin: ' \n' });
  await refused(['detail', 'Cone', 'x'.repeat(20001)]);
  await refused(['constructor']);
  is(fs.existsSync(path.join(panel, 'detail.json')), false);
  fs.rmSync(dir, { recursive: true });
});

test('every topic on the panel has facts and a demo', async () => {
  const { dir } = home();
  const topics = (await run(dir, ['topics'])).stdout.trim().split('\n');
  is(topics.length, 12);
  const concepts = fs.readFileSync(path.join(SKILL, 'references/concepts.md'), 'utf8');
  const sections = concepts.split(/^## /m).slice(1);
  is(
    sections.map((section) => section.split('\n', 1)[0]),
    topics
  );
  for (const section of sections.slice(0, -1))
    ok(
      section.includes('**Tell me more:**') && section.includes('**Show me:**'),
      section.slice(0, 20)
    );
  fs.rmSync(dir, { recursive: true });
});
