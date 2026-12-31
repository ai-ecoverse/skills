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

const codemode = (code) => ({ name: 'codemode', input: JSON.stringify({ code }) });
const inScript = (code) => skillCalls([codemode(code)], NAMES);

test('calls are found in bash and in the bash of a script, not in other tools', () => {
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

test('a string that a script never runs does not count', () => {
  for (const code of [
    'await tools.bash({ command: "echo ok" }); return "demo --do open;";',
    'await tools.bash({ command: "ls" }); text("demo go");',
    'const next = "demo go"; await tools.bash({ command: "ls" });',
    'await tools.bash({ command: "ls", description: "demo go" });',
    'await tools.bash({ command: "ls" }); await tools.write({ path: "a.sh", content: "demo go" });',
    'const { output } = await tools.bash({ command: "ls" }); if (output.includes("demo go")) return 1;',
    '// bash({ command: "demo go" })\nawait tools.bash({ command: "ls" });',
    'const sh = (command) => tools.bash({ command }); await sh("ls"); log("demo go");',
    'const never = () => tools.bash({ command: "demo go" });',
    `for (const name of ["demo", "ls"]) await tools.bash({ command: \`command -v \${name}\` });`,
    'await tools.bash({ command: "demo go" ',
  ])
    is([code, inScript(code)], [code, 0]);
});

test('a script runs what reaches its bash, through names, helpers and lists', () => {
  for (const [code, calls] of [
    ['await tools.bash({ command: "demo a" }); return "demo b";', 1],
    ['await tools["bash"]({ "command": "demo a" })', 1],
    ['const { bash } = tools; await bash({ command: "demo a" });', 1],
    ['const sh = tools.bash; await sh({ command: "demo a" });', 1],
    ['const command = "demo a"; await tools.bash({ command });', 1],
    ['const args = { command: "demo a", timeout: 60 }; await tools.bash(args);', 1],
    ['const page = 3; await tools.bash({ command: "demo a " + page + " | head" });', 1],
    [`await tools.bash({ command: \`x=\${JSON.stringify(1)}; demo a "$x"\` });`, 1],
    ['await tools.bash({ command: ["cd /tmp", "demo a", "demo b"].join("\\n") });', 2],
    ['const sh = (command) => tools.bash({ command }); await sh("demo a"); await sh("demo b");', 2],
    [
      `async function step(what) { return tools.bash({ command: \`demo --do "\${what}"\` }); } await step("a"); await step("b");`,
      2,
    ],
    ['for (const c of ["demo a", "ls", "demo b"]) await tools.bash({ command: c });', 2],
    [
      'const all = ["demo a", "demo b"]; await Promise.all(all.map((c) => tools.bash({ command: c })));',
      2,
    ],
    [
      'const sh = (c) => tools.bash({ command: c }); await Promise.all(["demo a", "demo b"].map(sh));',
      2,
    ],
    ['const bash = (command) => tools.bash({ command }); await bash("demo a");', 1],
    [
      '{ const command = "demo a"; await tools.bash({ command }); } { const command = "ls"; await tools.bash({ command }); }',
      1,
    ],
    ['var x = x; await tools.bash({ command: x }); await tools.bash({ command: "demo a" });', 1],
    ['await (async () => { await tools.bash({ command: "demo a" }); })();', 1],
    ['await new Promise((done) => tools.bash({ command: "demo a" }).then(done));', 1],
    ['for (let i = 0; i < 9; i += 1) await tools.bash({ command: "demo a" });', 1],
    [
      'const again = async (n) => { await tools.bash({ command: "demo a" }); if (n) await again(n - 1); }; await again(2);',
      1,
    ],
  ])
    is([code, inScript(code)], [code, calls]);
});
