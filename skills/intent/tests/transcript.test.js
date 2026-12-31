import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is } from 'tst';
import * as transcriptMod from '../scripts/transcript.js';
import { withHome } from './engine.js';
import { load } from './extract.js';

const transcript = transcriptMod.default || transcriptMod;

const call = (tool, input) => `\`${tool}\` ${JSON.stringify(input, null, 2)}`;
const result = (text) => `### Result\n\n\`\`\`\n${text}\n\`\`\``;
const SESSION = `${[
  '# intent-arm',
  '## Request\n\nOpen the shop.\n## Notes\nBe quick.',
  `## Answer\n\nFirst the page, then its help.\n\n${call('bash', { command: 'intent --intent "open https://x"\nsleep 1' })}\n\n${call('bash', { command: 'intent --help', timeout: 60 })}`,
  result('✓ opened https://x\n```\n## Answer\n```\nmore'),
  result('intent — one browser step'),
  `## Answer\n\n${call('read', { path: 'shot.png' })}`,
  result(''),
  '## Answer\n\nDone.\n\n## Result\n\nFINAL ANSWER: 330 metres',
].join('\n\n')}\n`;

test('toolCalls: every call with its command and what it put into the context', () => {
  is(transcript.toolCalls(SESSION), [
    {
      tool: 'bash',
      command: 'intent --intent "open https://x"\nsleep 1',
      chars: 41,
      result: '✓ opened https://x\n```\n## Answer\n```\nmore',
    },
    { tool: 'bash', command: 'intent --help', chars: 25, result: 'intent — one browser step' },
    { tool: 'read', command: '', chars: 0, result: '' },
  ]);
  is(transcript.turnsIn(SESSION), 3);
  is([transcript.toolCalls(''), transcript.turnsIn('')], [[], 0]);
});

test('stats: count, mean, median, most and total', () => {
  is(transcript.stats([3, 1, 2]), { n: 3, mean: 2, p50: 2, max: 3, total: 6 });
  is(transcript.stats([]), null);
});

const SOURCE = fs.readFileSync(new URL('../scripts/intent-arm.jsh', import.meta.url), 'utf8');

test("readTranscript takes the scoop's transcript, from its user's folder first", async () => {
  await withHome(async ({ dir }) => {
    const own = path.join(dir, os.userInfo().username);
    fs.mkdirSync(own);
    fs.writeFileSync(path.join(own, 'arm-1.md'), 'mine');
    fs.writeFileSync(path.join(dir, 'arm-1.md'), 'shared');
    fs.writeFileSync(path.join(dir, 'arm-2.md'), 'shared');
    const { readTranscript } = load(SOURCE, ['readTranscript'], { fs, os, path, SESSIONS: dir });
    is(await readTranscript('arm-1'), 'mine');
    is(await readTranscript('arm-2'), 'shared');
    is(await readTranscript('arm-3'), '');
  });
});

test('scriptsIn walks the scoop directory and keeps only scripts', async () => {
  await withHome(async ({ dir }) => {
    fs.mkdirSync(path.join(dir, 'lib'));
    fs.writeFileSync(path.join(dir, 'run.sh'), 'echo hi');
    fs.writeFileSync(path.join(dir, 'lib/a.mjs'), 'export {}');
    fs.writeFileSync(path.join(dir, 'notes.md'), '# not a script');
    const { scriptsIn } = load(SOURCE, ['scriptsIn'], { fs });
    is(
      (await scriptsIn(dir)).sort((a, b) => a.name.localeCompare(b.name)),
      [
        { name: 'lib/a.mjs', text: 'export {}' },
        { name: 'run.sh', text: 'echo hi' },
      ]
    );
  });
});
