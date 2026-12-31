import test, { is } from 'tst';
import { countCalls, shellCommands, skillCalls } from './calls.mjs';

const NAMES = ['demo', 'demo.jsh'];
const count = (script) => countCalls(script, NAMES);

test('a script splits into its commands, quotes and substitutions kept apart', () => {
  is(shellCommands(`a 'b; c' "d | $(e f)" && g\\ h`), [['e', 'f'], ['a', 'b; c', 'd | '], ['g h']]);
  is(shellCommands('# a; b\nc 2>&1 | d # e\n'), [['c', '2>&1'], ['d']]);
  is(shellCommands("cat <<'EOF' > x\ndemo go\nEOF\nls"), [['cat', '>', 'x'], ['ls']]);
  is(shellCommands('cat <<EOF\ndemo go'), [['cat']]);
  is(shellCommands("a $(b ')' (c) \\))"), [['b', ')'], ['c'], [')'], ['a', '']]);
  is(shellCommands('a $(b'), [['b'], ['a', '']]);
});

test('every way to run a command counts', () => {
  for (const script of [
    'demo --do "x"',
    'demo',
    'cd /tmp && demo go | head -3',
    'A=1 timeout -k 5 60 demo go',
    'if ! demo go; then echo no; fi',
    'for i in 1 2; do demo go "$i"; done',
    'x=$(demo go); echo "$x"',
    'echo "got: $(demo go)"',
    'echo `demo go`',
    'nohup demo serve > "$(mktemp)" 2>&1 &',
    "bash -c 'demo go'",
    '/opt/user/node_modules/.bin/demo go',
    'jsh /usr/share/skills/demo/scripts/demo.jsh go',
    'demo \\\n  go',
  ])
    is([script, count(script)], [script, 1]);
  is(count('demo a; demo b && demo c'), 3);
});

test('naming, looking up or asking for the help of a command does not count', () => {
  for (const script of [
    'command -v demo',
    'demo --help',
    'demo -h | head',
    'cat /usr/share/skills/demo/SKILL.md',
    'echo "demo go"',
    'echo demo; ls demo',
    '# demo go',
    'other --intent "demo; demo go"',
    'demo-other go',
    'bash demo.sh',
    '',
  ])
    is([script, count(script)], [script, 0]);
});

test('calls are found in bash and in the bash of a script, not in other tools', () => {
  const codemode = (code) => ({ name: 'codemode', input: JSON.stringify({ code }) });
  is(skillCalls([{ name: 'bash', input: 'demo a' }, { name: 'bash' }], NAMES), 1);
  is(
    skillCalls(
      [
        codemode(
          'const a = await tools.bash({ command: \'demo a "it\\\'s"\' });\nawait tools.bash({ command: `demo b "$a"\\ndemo c` });'
        ),
      ],
      NAMES
    ),
    3
  );
  is(skillCalls([codemode('return "demo a"')], NAMES), 0);
  is(skillCalls([{ name: 'codemode', input: 'bash("demo a")' }], NAMES), 1);
  is(skillCalls([{ name: 'read', input: 'demo a' }, { name: 'codemode' }], NAMES), 0);
});
