import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';

const ROOT = process.cwd();
const SKILL = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
const COMMANDS = [
  'start',
  'ls',
  'text',
  'type',
  'key',
  'mouse',
  'screenshot',
  'serial',
  'state',
  'stop',
  '--version',
  '--help',
];
const START_OPTIONS = [
  '-n',
  '-m',
  '-cdrom',
  '-hda',
  '-hdb',
  '-fda',
  '-boot',
  '-kernel',
  '-initrd',
  '-append',
  '-state',
  '-net',
  '-vga',
  '-acpi',
  '-bios',
  '-vgabios',
];
const TRIGGERS = [
  '"v86"',
  '"qemu"',
  '"virtual machine"',
  '"VM"',
  '"boot an ISO"',
  '"DOS game"',
  '"retro OS"',
  '"Alpine VM"',
  '"install an OS"',
  '"run a VM"',
];
const RETIRED = [
  /\bipk\b/,
  /\/workspace\/\.v86/,
  /seabios\.bin|vgabios\.bin/,
  /--fps/,
  /v86-serve-/,
  /\bhost9p\b/,
  /arch_state/,
  /0\.5\.424/,
  /v86\.jsh/,
];
const LIMITS = "What doesn't work";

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

const meta = frontmatter(SKILL) || {};
const description = meta.description || '';

test('the frontmatter parses and names the skill v86, with no command wiring', () => {
  ok(frontmatter(SKILL), 'SKILL.md has no frontmatter that parses');
  is(meta.name, 'v86');
  is(meta['allowed-tools'], 'bash');
  is(meta.command, undefined);
  is(meta.script, undefined);
});

test('the description fits tessl-lint and keeps the trigger phrases', () => {
  ok(description.length > 200, 'description is too short to route on');
  ok(description.length <= 1024, `description is ${description.length} chars`);
  ok(description.includes('@ai-ecoverse/js-v86'), 'description lacks the package');
  for (const phrase of TRIGGERS) ok(description.includes(phrase), `description lacks ${phrase}`);
  ok(/32-bit/.test(description), 'description must say the guest is 32-bit');
  ok(/never x86_64/.test(description), 'description must rule out x86_64');
  ok(/\bvpod\b/.test(description), 'description must point Linux shells to vpod');
});

test('the install line names @ai-ecoverse/js-v86 without a version', () => {
  const lines = codeLines(SKILL);
  ok(lines.includes('pnpm add -g @ai-ecoverse/js-v86'), 'no `pnpm add -g @ai-ecoverse/js-v86`');
  ok(!/@ai-ecoverse\/js-v86@/.test(SKILL), 'the skill pins a package version');
  ok(lines.includes('v86 --version'), 'the install is not checked with v86 --version');
});

test('the skill ships no command, package or references of its own', () => {
  is(
    filesUnder(ROOT).filter((f) => !f.startsWith('tests/') && f !== 'SKILL.md'),
    []
  );
});

test('every v86 call uses a subcommand the package has', () => {
  const calls = codeLines(SKILL).filter((line) => /^v86\b/.test(line));
  ok(calls.length >= 15, `only ${calls.length} v86 calls`);
  for (const line of calls) {
    const sub = line.split(/\s+/)[1];
    ok(COMMANDS.includes(sub), `v86 ${sub} is not a v86 subcommand`);
  }
});

test('every v86 start option is one the package parses', () => {
  const starts = codeLines(SKILL).filter((line) => /^v86 start\b/.test(line));
  ok(starts.length >= 4, `only ${starts.length} v86 start examples`);
  for (const line of starts)
    for (const option of line.split(/\s+/).filter((w) => /^-[a-z]/.test(w)))
      ok(START_OPTIONS.includes(option), `v86 start has no ${option}`);
  for (const option of START_OPTIONS)
    ok(new RegExp(`[\\s\`[]${option}\\b`).test(SKILL), `the skill does not mention ${option}`);
});

test('nothing retired is offered: no ipk, BIOS downloads, serve streaming or old pins', () => {
  for (const pattern of RETIRED) ok(!pattern.test(SKILL), `SKILL.md still matches ${pattern}`);
});

test('-fs9p and serve appear only as things that do not work', () => {
  for (const line of codeLines(SKILL)) {
    ok(!/-fs9p/.test(line), `a command uses -fs9p: ${line}`);
    ok(!/\bserve\b/.test(line), `a command serves the screen: ${line}`);
  }
  for (const { title, text } of sections(SKILL)) {
    if (title === LIMITS) continue;
    ok(!/-fs9p|\bserve\b/.test(text), `section "${title}" mentions -fs9p or serve`);
  }
  ok(!/-fs9p|\bserve\b/.test(description), 'the description offers -fs9p or serve');
});

test('no step downloads with curl, which the kernel shell lacks', () => {
  for (const line of codeLines(SKILL)) ok(!/\bcurl\b/.test(line), `a command runs curl: ${line}`);
  const images = sections(SKILL).find(({ title }) => title === 'Get a guest image');
  ok(images, 'no section on getting a guest image');
  ok(/no guest/.test(images.text), 'the image section does not say no guest is bundled');
  ok(/has no\s+`curl`/.test(images.text), 'the image section does not say curl is missing');
  ok(/CORS/.test(images.text), 'the image section does not explain the CORS limit');
});

test('the guest is 32-bit only and x86_64 needs go to vpod', () => {
  const text = body(SKILL);
  ok(/32-bit x86 CPU/.test(text), 'the body does not say the CPU is 32-bit');
  ok(/i386\/i686/.test(text), 'the body does not name i386/i686 builds');
  ok(/never x86_64/.test(text), 'the body does not rule out x86_64');
  ok(/x86_64-only system, use the vpod skill/.test(text), 'the body does not point to vpod');
});

test('the network relay, runtime records and licence are stated', () => {
  const text = body(SKILL);
  ok(text.includes('-net ne2k,relay=fetch'), 'no relay=fetch network');
  ok(/upgraded to https except for\s+localhost/.test(text), 'the https upgrade is not stated');
  ok(text.includes('~/.local/state/v86/run'), 'the run directory is not stated');
  ok(text.includes('$XDG_STATE_HOME/v86/run'), 'the XDG_STATE_HOME directory is not stated');
  ok(text.includes('$XDG_RUNTIME_DIR/v86'), 'the XDG_RUNTIME_DIR directory is not stated');
  const licence = sections(SKILL).find(({ title }) => title === 'Licence');
  ok(licence, 'no licence section');
  for (const phrase of ['BSD-2-Clause', 'SeaBIOS', 'LGPL-3.0', 'THIRD-PARTY-NOTICES.md'])
    ok(licence.text.includes(phrase), `the licence section lacks ${phrase}`);
});

test('the limits are stated', () => {
  const limits = sections(SKILL).find(({ title }) => title === LIMITS);
  ok(limits, 'no limits section');
  for (const phrase of [
    "Disks don't persist",
    'No `serve`',
    'No `-fs9p`',
    'No sound',
    'A reload ends every VM',
  ])
    ok(limits.text.includes(phrase), `the limits section lacks ${phrase}`);
  ok(
    /on\s+slicc-kernel's Node entry it refuses/.test(body(SKILL)),
    'screenshot on Node is not stated'
  );
});
