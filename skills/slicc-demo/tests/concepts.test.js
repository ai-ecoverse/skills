import fs from 'node:fs';
import test, { is, ok } from 'tst';

const concepts = fs.readFileSync(new URL('../references/concepts.md', import.meta.url), 'utf8');

test('the shell card names commands SLICC 7 has', () => {
  const [, shell] = /^\*\*Shell\*\*: (.*)$/m.exec(concepts);
  const commands = [...shell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  ok(commands.includes('crontab') && commands.includes('ntfy'), commands.join(' '));
  is(
    commands.filter((name) => /^(crontask|webhook|fswatch|oauth-token)$/.test(name)),
    []
  );
});
