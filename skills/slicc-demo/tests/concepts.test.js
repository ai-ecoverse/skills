import fs from 'node:fs';
import test, { is, ok } from 'tst';

const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const SLICC_6 =
  /\b(?:scoop_scoop|feed_scoop|crontask|fswatch|oauth-token|sprinkle (?:open|send|close|list|show)|\/workspace\/|\/mnt\/skills)/g;

test('the skill names no command or path that only SLICC 6 has', () => {
  for (const file of ['SKILL.md', 'references/concepts.md'])
    is(read(file).match(SLICC_6), null, file);
});

test('the shell card names commands SLICC 7 has', () => {
  const [, shell] = /^## Shell$([\s\S]*?)^## /m.exec(read('references/concepts.md'));
  for (const name of ['rg', 'jq', 'curl', 'pnpm']) ok(shell.includes(`\`${name}\``), name);
});
