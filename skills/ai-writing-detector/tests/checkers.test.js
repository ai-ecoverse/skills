import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const DRAFT =
  'We delve into a rich tapestry of insights.\nIt is a testament to the robust landscape — not just a tool, but a journey.\n';
const files = { '/home/draft.md': DRAFT, '/home/empty.md': ' \n' };
const check = (name, words) =>
  run(`scripts/${name}.jsh`, words, { modules: { fs: nodeFs(files) } });

test('check-ai-words reports the rates of a draft and warns about a short one', async () => {
  const r = await check('check-ai-words', ['/home/draft.md']);
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('| **delve** | 1 | 0.00 |'), r.stdout);
  ok(r.stdout.includes('### Confidence: HIGH'));
  is(r.stderr, 'Warning: File has only 24 words. Results may be unreliable.\n');
});

test('check-ai-words --json gives the same counts before or after the file', async () => {
  for (const words of [
    ['--json', '/home/draft.md'],
    ['/home/draft.md', '3', '--json'],
  ]) {
    const r = await check('check-ai-words', words);
    is(r.exitCode, 0, r.stderr);
    const report = JSON.parse(r.stdout);
    is([report.file, report.words, report.multiplier], ['/home/draft.md', 24, 3]);
    is(report.confidence, 'high');
    is(report.violations, report.vocabulary.filter((w) => w.violation).length);
    is(report.vocabulary[0], {
      word: 'delve',
      count: 1,
      expected: 0,
      ratePerMillion: 41666.67,
      basePerMillion: 0.64,
      ratio: 65104.2,
      violation: true,
    });
  }
});

test('the multiplier changes what counts as a violation', async () => {
  const r = await check('check-ai-words', ['/home/draft.md', '100000', '--json']);
  const report = JSON.parse(r.stdout);
  is([report.multiplier, report.violations, report.confidence], [100000, 0, 'pass']);
});

test('check-ai-patterns scores dashes, vocabulary and phrases', async () => {
  const text = await check('check-ai-patterns', ['/home/draft.md']);
  is(text.exitCode, 0, text.stderr);
  ok(text.stdout.startsWith('# AI Pattern Analysis Report\n\n**File:** `/home/draft.md`\n'));
  ok(text.stdout.includes('| **Score** | 6 / 7 |'), text.stdout);
  const report = JSON.parse(
    (await check('check-ai-patterns', ['--json', '/home/draft.md'])).stdout
  );
  is([report.score, report.confidence, report.dashes.em], [6, 'high', 1]);
  is(report.phrases, [{ label: 'Tapestry metaphor', count: 1 }]);
  is(report.juxtapositions, [{ label: 'Not just X, but Y', count: 1 }]);
});

test('an empty file is a finding of nothing, in --json mode too', async () => {
  for (const name of ['check-ai-words', 'check-ai-patterns', 'check-llm-cliches']) {
    const text = await check(name, ['/home/empty.md']);
    is(text.exitCode, 0, text.stderr);
    ok(text.stdout.startsWith('Input file is empty'), name);
    const json = await check(name, ['/home/empty.md', '--json']);
    is(json.exitCode, 0, json.stderr);
    is(JSON.parse(json.stdout).words, 0, name);
  }
});

test('a missing file, no file and an unknown option fail in --json mode', async () => {
  for (const [name, code] of [
    ['check-ai-words', 1],
    ['check-ai-patterns', 1],
    ['check-llm-cliches', 2],
  ]) {
    const gone = await check(name, ['/home/gone.md', '--json']);
    is([gone.exitCode, gone.stdout], [code, ''], name);
    ok(gone.stderr.includes('/home/gone.md') && !gone.stderr.includes('\n    at '), gone.stderr);
    is((await check(name, ['--json'])).exitCode, code, name);
    const odd = await check(name, ['/home/draft.md', '--nope']);
    is([odd.exitCode, odd.stdout], [code, ''], name);
    ok(odd.stderr.includes('--nope'), odd.stderr);
  }
});

test('check-llm-cliches reports matches, a review contribution and the catalog', async () => {
  const text = await check('check-llm-cliches', ['/home/draft.md']);
  is(text.exitCode, 0, text.stderr);
  ok(text.stdout.startsWith('# LLM cliché analysis\n'));
  const review = await check('check-llm-cliches', ['review', '--path', '/home/draft.md']);
  const card = JSON.parse(review.stdout);
  is([card.source, card.id], ['check-llm-cliches', 'cliches:/home/draft.md']);
  const catalog = JSON.parse((await check('check-llm-cliches', ['--list', '--json'])).stdout);
  is(Object.keys(catalog[0]), ['id', 'name', 'group']);
  const self = await check('check-llm-cliches', ['--test', '--json']);
  is([self.exitCode, JSON.parse(self.stdout).failed], [0, []]);
});
