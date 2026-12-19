import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';

const ROOT = process.cwd();
const SKILL = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
const COMMANDS = [
  'run',
  'python',
  'put',
  'get',
  'start',
  'stop',
  'ls',
  'rm',
  'snapshots',
  'pull',
  'import',
  'clean',
  'info',
];
const TRIGGERS = [
  'Linux shell',
  'POSIX sandbox',
  'untrusted or throwaway code',
  'persistent scratch box',
  'files survive between commands',
  "SLICC's own shell lacks",
  '"vpod"',
  '"run this in Linux"',
  '"Linux VM"',
  '"run untrusted code"',
];
const RETIRED = [
  /\bipk\b/,
  /\/preview\//,
  /--cors-proxy/,
  /\bvpod (install|remote)\b/,
  /vpod\.jsh/,
];

function frontmatter(text) {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) return null;
  const fields = {};
  let key = null;
  let folded = false;
  for (const line of match[1].split('\n')) {
    const field = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (field) {
      key = field[1];
      folded = /^[>|]-?$/.test(field[2]);
      fields[key] = folded ? '' : field[2];
    } else if (key && folded && /^\s+\S/.test(line)) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim();
    } else if (line.trim()) {
      return null;
    }
  }
  return fields;
}

function body(text) {
  return text.replace(/^---\n[\s\S]*?\n---\n/, '');
}

function sections(text) {
  const out = [];
  let current = { title: '', lines: [] };
  for (const line of body(text).split('\n')) {
    const heading = /^##\s+(.*)$/.exec(line);
    if (heading) {
      out.push(current);
      current = { title: heading[1].trim(), lines: [] };
    } else current.lines.push(line);
  }
  out.push(current);
  return out.map((s) => ({ title: s.title, text: s.lines.join('\n') }));
}

function codeLines(text) {
  return [...body(text).matchAll(/```[a-z]*\n([\s\S]*?)```/g)]
    .flatMap((m) => m[1].split('\n'))
    .map((line) => line.replace(/\s+#\s.*$/, '').trim())
    .filter(Boolean);
}

function filesUnder(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...filesUnder(full));
    else out.push(path.relative(ROOT, full));
  }
  return out;
}

const meta = frontmatter(SKILL);

test('the frontmatter parses and names the skill vpod, with no command wiring', () => {
  ok(meta, 'SKILL.md has no frontmatter that parses');
  is(meta.name, 'vpod');
  is(meta['allowed-tools'], 'bash');
  is(meta.command, undefined);
  is(meta.script, undefined);
});

test('the description fits tessl-lint and keeps the trigger phrases', () => {
  ok(meta.description.length > 200, 'description is too short to route on');
  ok(meta.description.length <= 1024, `description is ${meta.description.length} chars`);
  ok(meta.description.includes('@ai-ecoverse/js-vpod'), 'description lacks the package');
  for (const phrase of TRIGGERS)
    ok(meta.description.includes(phrase), `description lacks ${phrase}`);
  ok(/no network/i.test(meta.description), 'description must say the guest has no network');
});

test('the install line names @ai-ecoverse/js-vpod without a version', () => {
  const lines = codeLines(SKILL);
  ok(lines.includes('pnpm add -g @ai-ecoverse/js-vpod'), 'no `pnpm add -g @ai-ecoverse/js-vpod`');
  ok(!/@ai-ecoverse\/js-vpod@/.test(SKILL), 'the skill pins a package version');
});

test('the skill ships no command of its own', () => {
  is(
    filesUnder(ROOT).filter(
      (f) => !f.startsWith('tests/') && f !== 'SKILL.md' && !f.startsWith('references/')
    ),
    []
  );
});

test('every vpod call uses a subcommand the package has', () => {
  const calls = codeLines(SKILL).filter((line) => /^vpod\b/.test(line));
  ok(calls.length >= 10, `only ${calls.length} vpod calls`);
  for (const line of calls) {
    const sub = line.split(/\s+/)[1];
    ok(COMMANDS.includes(sub), `vpod ${sub} is not a vpod subcommand`);
  }
});

test('nothing retired is offered: no ipk, /preview/, relay or old script', () => {
  for (const pattern of RETIRED) ok(!pattern.test(SKILL), `SKILL.md still matches ${pattern}`);
});

test('apk add and pip install appear only as things that fail', () => {
  for (const line of codeLines(SKILL))
    ok(!/\b(apk add|pip install|uv pip)\b/.test(line), `a command runs ${line}`);
  for (const { title, text } of sections(SKILL)) {
    if (title === "What doesn't work") {
      ok(/No network in the guest/.test(text), 'the limits section lacks the network');
      ok(/`apk add`/.test(text), 'the limits section lacks apk add');
      continue;
    }
    ok(
      !/\b(apk add|pip install)\b/.test(text),
      `section "${title}" mentions apk add or pip install`
    );
  }
  const sentence = meta.description.split(/(?<=\.)\s+/).find((s) => s.includes('apk add'));
  ok(
    sentence && /no network/i.test(sentence) && /fail/.test(sentence),
    'description offers apk add'
  );
});

test('the limits are stated', () => {
  const limits = sections(SKILL).find(({ title }) => title === "What doesn't work");
  ok(limits, 'no limits section');
  for (const phrase of [
    'No snapshot building',
    'powers the guest off',
    'No JIT',
    'One command at a time',
  ])
    ok(limits.text.includes(phrase), `the limits section lacks ${phrase}`);
});
