import { readFileSync } from 'node:fs';
import test, { is, ok } from 'tst';
import * as runtime from './jsh-runtime.js';

const { runEslint } = runtime.default || runtime;
const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const FLAT_CONFIG = 'export default [{ files: ["**/*.js"], rules: { semi: "error" } }];\n';
const BASE_FILES = {
  '/workspace/proj/eslint.config.js': FLAT_CONFIG,
  '/workspace/proj/a.js': 'var a = 1\n',
};

const ONE_ERROR = [
  { ruleId: 'semi', severity: 2, message: 'Missing semicolon', line: 1, column: 10 },
];

const rulesOf = (config) => config.map((entry) => entry.rules).filter(Boolean);

/* -------------------------------- usage ---------------------------------- */

test('--help prints usage and the project-local install line, and exits 0', async () => {
  const r = await runEslint({ argv: ['--help'] });
  is(r.exitCode, 0);
  ok(/Usage:/.test(r.stdout));
  ok(r.stdout.includes("cd /opt/user && pnpm add <this skill's folder>"));
  ok(r.stdout.includes('cd <project> && pnpm add -D eslint @eslint/js'));
  ok(!/ipk|esbuild-wasm/.test(r.stdout), 'no SLICC 6 install line');
  ok(!r.required.includes('eslint/universal'), 'help must not load eslint');
});

test('an unknown option exits 2 and names it', async () => {
  const r = await runEslint({ argv: ['--nope', 'a.js'], files: BASE_FILES });
  is(r.exitCode, 2);
  ok(/unknown option: --nope/.test(r.stderr));
});

test('--version answers before target or config resolution', async () => {
  const r = await runEslint({ argv: ['--version'], files: {}, version: '10.10.0' });
  is(r.exitCode, 0);
  is(r.stdout.trim(), '10.10.0');
  is(r.lints, []);
});

test('--version without eslint installed names the reinstall command', async () => {
  const r = await runEslint({ argv: ['--version'], missing: ['eslint/universal'] });
  is(r.exitCode, 2);
  is(
    r.stderr.trim(),
    "eslint: eslint is not installed with this command (reinstall it: cd /opt/user && pnpm add <this skill's folder>)"
  );
  is(r.stdout, '');
});

test('--fix and --fix-dry-run are mutually exclusive', async () => {
  const r = await runEslint({ argv: ['--fix', '--fix-dry-run', 'a.js'], files: BASE_FILES });
  is(r.exitCode, 2);
  ok(/cannot be used together/.test(r.stderr));
});

/* ---------------------------- config loading ------------------------------ */

test('discovery walks toward / and imports the ESM config it finds', async () => {
  const r = await runEslint({
    argv: ['src/deep/x.js'],
    files: {
      '/workspace/proj/eslint.config.js': FLAT_CONFIG,
      '/workspace/proj/src/deep/x.js': 'var x = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.linted(), ['/workspace/proj/src/deep/x.js']);
  is(rulesOf(r.lints[0].config), [{ semi: 'error' }]);
  is(r.constructed, [{ cwd: '/workspace/proj' }]);
});

test('a directory target starts discovery AT the directory', async () => {
  // `eslint .` must find the project's own config, not walk past it.
  const r = await runEslint({
    argv: ['.'],
    files: {
      '/workspace/eslint.config.js':
        'export default [{ files: ["**/*.js"], rules: { outer: "error" } }];\n',
      '/workspace/proj/eslint.config.js': FLAT_CONFIG,
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(rulesOf(r.lints[0].config), [{ semi: 'error' }]);
});

test('an eslint.config.mjs loads', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.mjs': 'export default { rules: { eqeqeq: "error" } };\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(rulesOf(r.lints[0].config), [{ eqeqeq: 'error' }]);
});

test('an eslint.config.cjs loads through module.exports', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.cjs':
        'module.exports = [[{ rules: { eqeqeq: "error" } }], { rules: { semi: "warn" } }];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(rulesOf(r.lints[0].config), [{ eqeqeq: 'error' }, { semi: 'warn' }]);
});

test('a CommonJS eslint.config.js loads', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.js': 'module.exports = [{ rules: { semi: "error" } }];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(rulesOf(r.lints[0].config), [{ semi: 'error' }]);
});

test('a config resolves a package installed in the project', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.js':
        'import preset from "eslint-preset-fixture";\nexport default [preset];\n',
      '/workspace/proj/node_modules/eslint-preset-fixture/package.json':
        '{ "name": "eslint-preset-fixture", "type": "module", "exports": "./index.js" }\n',
      '/workspace/proj/node_modules/eslint-preset-fixture/index.js':
        'export default { rules: { "no-var": "error" } };\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(rulesOf(r.lints[0].config), [{ 'no-var': 'error' }]);
});

test('a config importing a package missing from the project names the project-local install', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.js':
        'import js from "@eslint-fixture/missing/configs";\nexport default [js];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 2);
  is(
    r.stderr.trim(),
    'eslint: /workspace/proj/eslint.config.js imports @eslint-fixture/missing, which is not installed in the project (run: cd /workspace/proj && pnpm add -D @eslint-fixture/missing)'
  );
  is(r.lints, []);
});

test('a CommonJS config requiring a missing package gets the same hint', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.cjs':
        'module.exports = [require("eslint-plugin-fixture-missing")];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 2);
  ok(r.stderr.includes('imports eslint-plugin-fixture-missing, which is not installed'));
  ok(r.stderr.includes('cd /workspace/proj && pnpm add -D eslint-plugin-fixture-missing'));
});

test('a missing relative import is reported as is, without an install hint', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.js': 'import x from "./shared.js";\nexport default [x];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 2);
  ok(r.stderr.startsWith('eslint: /workspace/proj/eslint.config.js: '));
  ok(r.stderr.includes('/workspace/proj/shared.js'));
  ok(!r.stderr.includes('pnpm add'));
});

test('a config that does not parse exits 2 naming the config', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.js': 'export default [;\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 2);
  ok(r.stderr.startsWith('eslint: /workspace/proj/eslint.config.js: '));
  is(r.lints, []);
});

test('an empty config exits 2', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.js': 'export default [];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 2);
  is(r.stderr.trim(), 'eslint: empty configuration: nothing to lint with');
});

test('--config loads the named file instead of discovering one', async () => {
  const r = await runEslint({
    argv: ['--config', 'conf/lint.mjs', 'a.js'],
    files: {
      ...BASE_FILES,
      '/workspace/proj/conf/lint.mjs': 'export default [{ rules: { eqeqeq: "error" } }];\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(rulesOf(r.lints[0].config), [{ eqeqeq: 'error' }]);
  is(r.constructed, [{ cwd: '/workspace/proj/conf' }]);
});

test('a TypeScript config is rejected with a precise message', async () => {
  const r = await runEslint({
    argv: ['a.js'],
    files: {
      '/workspace/proj/eslint.config.ts': 'export default [];\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 2);
  ok(/TypeScript/.test(r.stderr));
});

test('no config and no --rule exits 2 naming the search start', async () => {
  const r = await runEslint({ argv: ['a.js'], files: { '/workspace/proj/a.js': 'var a = 1\n' } });
  is(r.exitCode, 2);
  ok(/no flat config found from \/workspace\/proj/.test(r.stderr));
});

test('--no-config-lookup with --rule derives concrete file patterns', async () => {
  // ESLint treats a bare `**/*` as universal and would opt no file in, so the
  // patterns must come from the extension list.
  const r = await runEslint({
    argv: ['--no-config-lookup', '--rule', '{"eqeqeq":"error"}', 'a.js'],
    files: BASE_FILES,
  });
  is(r.exitCode, 0, r.stderr);
  const config = r.lints[0].config;
  is(config.length, 1);
  is(config[0].rules, { eqeqeq: 'error' });
  ok(config[0].files.includes('**/*.js'), 'expected concrete patterns');
  ok(!config[0].files.includes('**/*'), 'a universal pattern opts nothing in');
  is(r.constructed, [{ cwd: '/workspace/proj' }]);
});

test('--rule layers on top of a config file', async () => {
  const r = await runEslint({ argv: ['--rule', '{"eqeqeq":"warn"}', 'a.js'], files: BASE_FILES });
  const config = r.lints[0].config;
  is(config[config.length - 1], { rules: { eqeqeq: 'warn' } });
  is(rulesOf(config), [{ semi: 'error' }, { eqeqeq: 'warn' }]);
});

test('a missing eslint names the reinstall command before any lint', async () => {
  const r = await runEslint({ argv: ['a.js'], files: BASE_FILES, missing: ['eslint/universal'] });
  is(r.exitCode, 2);
  ok(r.stderr.includes('eslint is not installed with this command'));
  ok(r.stderr.includes("cd /opt/user && pnpm add <this skill's folder>"));
});

test('a missing minimatch names the reinstall command', async () => {
  const r = await runEslint({ argv: ['a.js'], files: BASE_FILES, missing: ['minimatch'] });
  is(r.exitCode, 2);
  ok(r.stderr.includes('minimatch is not installed with this command'));
});

test('the script never reaches for a shell or a helper process', async () => {
  const r = await runEslint({ argv: ['a.js'], files: BASE_FILES });
  is(r.exitCode, 0, r.stderr);
  ok(!r.required.includes('sliccy:exec'));
  ok(!r.required.includes('child_process'));
});

/* ---------------------------- target expansion ---------------------------- */

test('a directory is walked, skipping node_modules and .git', async () => {
  const r = await runEslint({
    argv: ['.'],
    files: {
      '/workspace/proj/eslint.config.js': FLAT_CONFIG,
      '/workspace/proj/a.js': 'var a = 1\n',
      '/workspace/proj/src/b.js': 'var b = 1\n',
      '/workspace/proj/node_modules/dep/index.js': 'var c = 1\n',
      '/workspace/proj/.git/hooks/x.js': 'var d = 1\n',
    },
  });
  is(r.linted(), [
    '/workspace/proj/a.js',
    '/workspace/proj/eslint.config.js',
    '/workspace/proj/src/b.js',
  ]);
});

test('file contents are read from disk', async () => {
  const r = await runEslint({ argv: ['a.js'], files: BASE_FILES });
  is(r.lints[0].source, 'var a = 1\n');
  is(r.lints[0].filename, '/workspace/proj/a.js');
});

test('an unreadable directory fails loudly instead of looking clean', async () => {
  // Swallowing the read error yields "no lintable files" and exit 0, which is
  // indistinguishable from a tree with nothing wrong in it.
  const r = await runEslint({
    argv: ['.'],
    files: BASE_FILES,
    breakReadDir: 'EIO: device is on fire',
  });
  is(r.exitCode, 2);
  ok(/could not read the target tree/.test(r.stderr));
  ok(/device is on fire/.test(r.stderr));
  ok(!/no lintable files/.test(r.stderr));
});

test('--ext narrows which extensions are walked', async () => {
  const r = await runEslint({
    argv: ['--ext', '.mjs', '.'],
    files: {
      '/workspace/proj/eslint.config.js': FLAT_CONFIG,
      '/workspace/proj/a.js': 'var a = 1\n',
      '/workspace/proj/b.mjs': 'var b = 1\n',
    },
  });
  is(r.linted(), ['/workspace/proj/b.mjs']);
});

test('a missing target is reported and exits 2', async () => {
  const r = await runEslint({ argv: ['nope.js'], files: BASE_FILES });
  is(r.exitCode, 2);
  ok(/nope\.js: no such file or directory/.test(r.stderr));
});

test('an empty directory reports no lintable files and exits 0', async () => {
  const r = await runEslint({
    argv: ['empty'],
    files: BASE_FILES,
    dirs: ['/workspace/proj/empty'],
  });
  is(r.exitCode, 0);
  is(r.stderr.trim(), 'eslint: no lintable files found');
});

/* ------------------------------- reporting -------------------------------- */

test('stylish reports the finding and exits 1', async () => {
  const r = await runEslint({ argv: ['a.js'], files: BASE_FILES, verify: () => ONE_ERROR });
  is(r.exitCode, 1);
  ok(/\/workspace\/proj\/a\.js/.test(r.stdout));
  ok(/1:10\s+error\s+Missing semicolon\s+semi/.test(r.stdout));
  ok(/1 problem \(1 error, 0 warnings\)/.test(r.stdout));
});

test('--json writes one document and nothing to stderr', async () => {
  const r = await runEslint({
    argv: ['--json', 'a.js'],
    files: BASE_FILES,
    verify: () => ONE_ERROR,
  });
  const doc = JSON.parse(r.stdout);
  is(doc.summary, { errors: 1, warnings: 0, filesLinted: 1, fixedFiles: 0 });
  is(doc.results[0].filePath, '/workspace/proj/a.js');
  is(doc.results[0].errorCount, 1);
  is(doc.results[0].messages[0].ruleId, 'semi');
  is(r.stderr, '');
  is(r.exitCode, 1);
});

test('--format json is the same reporter as --json', async () => {
  const a = await runEslint({
    argv: ['--json', 'a.js'],
    files: BASE_FILES,
    verify: () => ONE_ERROR,
  });
  const b = await runEslint({
    argv: ['--format', 'json', 'a.js'],
    files: BASE_FILES,
    verify: () => ONE_ERROR,
  });
  is(a.stdout, b.stdout);
});

test('compact prints one line per finding', async () => {
  const r = await runEslint({
    argv: ['--format', 'compact', 'a.js'],
    files: BASE_FILES,
    verify: () => ONE_ERROR,
  });
  is(r.stdout.trim(), '/workspace/proj/a.js: line 1, col 10, error - Missing semicolon (semi)');
});

test('an unknown formatter exits 2', async () => {
  const r = await runEslint({ argv: ['--format', 'nope', 'a.js'], files: BASE_FILES });
  is(r.exitCode, 2);
  ok(/unknown formatter: nope/.test(r.stderr));
});

test('a clean run prints nothing and exits 0', async () => {
  const r = await runEslint({ argv: ['a.js'], files: BASE_FILES });
  is(r.exitCode, 0);
  is(r.stdout, '');
});

test('--quiet drops warnings but keeps a fatal parse error', async () => {
  const r = await runEslint({
    argv: ['--quiet', 'a.js'],
    files: BASE_FILES,
    verify: () => [
      { ruleId: 'no-unused-vars', severity: 1, message: 'unused', line: 1, column: 1 },
      { ruleId: null, severity: 2, message: 'Parsing error: boom', line: 1, column: 1 },
    ],
  });
  ok(!r.stdout.includes('unused'), 'warning should be dropped');
  ok(/Parsing error: boom/.test(r.stdout));
  is(r.exitCode, 1);
});

test('--max-warnings turns warnings into a failure', async () => {
  const warning = () => [{ ruleId: 'x', severity: 1, message: 'w', line: 1, column: 1 }];
  const under = await runEslint({
    argv: ['--max-warnings', '1', 'a.js'],
    files: BASE_FILES,
    verify: warning,
  });
  is(under.exitCode, 0);
  const over = await runEslint({
    argv: ['--max-warnings', '0', 'a.js'],
    files: BASE_FILES,
    verify: warning,
  });
  is(over.exitCode, 1);
  ok(/exceeded the --max-warnings limit of 0/.test(over.stderr));
});

/* --------------------------------- fixes ---------------------------------- */

test('--fix writes the fixed output back', async () => {
  const r = await runEslint({
    argv: ['--fix', 'a.js'],
    files: BASE_FILES,
    fix: (source) => source.replace('1\n', '1;\n'),
  });
  is(r.exitCode, 0, r.stderr);
  is(r.read('/workspace/proj/a.js'), 'var a = 1;\n');
  is(r.lints[0].op, 'verifyAndFix');
});

test('--fix-dry-run reports the rewrite and writes nothing', async () => {
  const r = await runEslint({
    argv: ['--fix-dry-run', 'a.js'],
    files: BASE_FILES,
    fix: (source) => source.replace('1\n', '1;\n'),
  });
  is(r.read('/workspace/proj/a.js'), 'var a = 1\n');
  ok(/--fix would rewrite/.test(r.stderr));
});

test('a .jsh fix inside the body is written back without the wrapper', async () => {
  const r = await runEslint({
    argv: ['--fix', 's.jsh'],
    files: {
      '/workspace/proj/eslint.config.js': FLAT_CONFIG,
      '/workspace/proj/s.jsh': 'return 1\n',
    },
    fix: (source) => source.replace('return 1\n', 'return 1;\n'),
  });
  is(r.exitCode, 0, r.stderr);
  is(r.lints[0].source, '(async function () {\nreturn 1\n\n})');
  is(r.read('/workspace/proj/s.jsh'), 'return 1;\n');
});

test('a discarded wrapper fix leaves the file alone and still reports the real violations', async () => {
  // `verifyAndFix` returns only what is LEFT after fixing. When the fix is
  // thrown away because it rewrote the wrapper, those leftovers describe a file
  // that will never exist — `semi` can fix the body and the generated `})` in
  // one pass and report nothing, so the run would exit 0 over an unfixed file.
  const r = await runEslint({
    argv: ['--fix', 's.jsh'],
    files: {
      '/workspace/proj/eslint.config.js': FLAT_CONFIG,
      '/workspace/proj/s.jsh': 'var a = 1\n',
    },
    fix: (source) => source.replace(/\}\)$/, '});'),
    fixedMessages: [],
    verify: () => [
      { ruleId: 'semi', severity: 2, message: 'Missing semicolon', line: 2, endLine: 2 },
    ],
  });
  ok(/rewrote the script wrapper/.test(r.stderr));
  is(r.read('/workspace/proj/s.jsh'), 'var a = 1\n');
  is(
    r.lints.map((l) => l.op),
    ['verifyAndFix', 'verify']
  );
  ok(/1:0\s+error\s+Missing semicolon/.test(r.stdout));
  is(r.exitCode, 1);
});

/* --------------------------- global ignore logic -------------------------- */

test('a global-ignores block that carries a name is still honored', async () => {
  // ESLint's own globalIgnores(patterns, name) helper returns { name, ignores },
  // and requiring `ignores` to be the only key walks those trees anyway.
  const r = await runEslint({
    argv: ['.'],
    files: {
      '/workspace/proj/eslint.config.js':
        'export default [{ name: "my/global-ignores", ignores: ["dist/**", "eslint.config.js"] }, { files: ["**/*.js"], rules: {} }];\n',
      '/workspace/proj/dist/bundle.js': 'var a = 1\n',
      '/workspace/proj/src/app.js': 'var a = 1\n',
    },
  });
  is(r.exitCode, 0, r.stderr);
  is(r.linted(), ['/workspace/proj/src/app.js']);
});

test('a later negated ignore pattern re-includes the path', async () => {
  // ESLint evaluates ignores in order, so `!src/**/*.js` after `**/*.js` means
  // src IS linted. A short-circuiting matcher skipped it — and a skipped file
  // makes lint pass, so the gap is invisible.
  const r = await runEslint({
    argv: ['.'],
    files: {
      '/workspace/proj/eslint.config.mjs':
        'export default [{ ignores: ["**/*.js", "!src/**/*.js"] }, { files: ["**/*.js"], rules: {} }];\n',
      '/workspace/proj/src/app.js': 'var a = 1\n',
      '/workspace/proj/lib/other.js': 'var b = 1\n',
    },
  });
  is(r.linted(), ['/workspace/proj/eslint.config.mjs', '/workspace/proj/src/app.js']);
});

test('a pattern after the negation re-ignores the path', async () => {
  const r = await runEslint({
    argv: ['--ext', '.js', '.'],
    files: {
      '/workspace/proj/eslint.config.mjs':
        'export default [{ ignores: ["**/*.js", "!src/**/*.js", "src/app.js"] }, { files: ["**/*.js"], rules: {} }];\n',
      '/workspace/proj/src/app.js': 'var a = 1\n',
    },
  });
  is(r.linted(), [], 'precedence is order, not "negations win"');
});

test('a bare directory pattern ignores everything beneath it', async () => {
  const r = await runEslint({
    argv: ['--ext', '.js', '.'],
    files: {
      '/workspace/proj/eslint.config.mjs':
        'export default [{ ignores: ["build/"] }, { files: ["**/*.js"], rules: {} }];\n',
      '/workspace/proj/build/deep/x.js': 'var a = 1\n',
      '/workspace/proj/a.js': 'var a = 1\n',
    },
  });
  is(r.linted(), ['/workspace/proj/a.js']);
});

test('an explicitly named ignored file is reported, not silently skipped', async () => {
  const r = await runEslint({
    argv: ['skipme.js'],
    files: {
      '/workspace/proj/eslint.config.mjs':
        'export default [{ ignores: ["skipme.js"] }, { files: ["**/*.js"], rules: {} }];\n',
      '/workspace/proj/skipme.js': 'var a = 1\n',
    },
  });
  is(r.lints, []);
  ok(/0:0\s+warning\s+File ignored because of a matching ignore pattern\./.test(r.stdout));
  is(r.exitCode, 0);
});

test('a walked ignored file is skipped quietly', async () => {
  const r = await runEslint({
    argv: ['--ext', '.js', '.'],
    files: {
      '/workspace/proj/eslint.config.mjs':
        'export default [{ ignores: ["skipme.js"] }, { files: ["**/*.js"], rules: {} }];\n',
      '/workspace/proj/skipme.js': 'var a = 1\n',
    },
  });
  is(r.stdout, '');
  is(r.stderr, '');
});

/* ------------------------ wrapper-message filtering ----------------------- */

const JSH_FILES = (source) => ({
  '/workspace/proj/eslint.config.js': FLAT_CONFIG,
  '/workspace/proj/s.jsh': source,
});
const jshMessages = async (source, messages) => {
  const r = await runEslint({
    argv: ['--json', 's.jsh'],
    files: JSH_FILES(source),
    verify: () => messages,
  });
  return JSON.parse(r.stdout).results[0].messages;
};

test('a finding entirely inside the injected prefix is dropped', async () => {
  // This is what `no-unused-vars` did to a NAMED wrapper: a report on line 1 of
  // a file whose line 1 is the user's first real statement.
  const messages = await jshMessages('const x = 1\n', [
    { ruleId: 'no-unused-vars', severity: 2, message: "'__slicc' is defined", line: 1, endLine: 1 },
  ]);
  is(messages, []);
});

test('a finding that starts in the wrapper but spans the body is kept', async () => {
  const messages = await jshMessages('const x = 1\nconst y = 2\n', [
    { ruleId: 'indent', severity: 2, message: 'Expected indentation', line: 1, endLine: 3 },
  ]);
  is(messages.length, 1);
  is(messages[0].ruleId, 'indent');
});

test('a finding on the injected suffix line is dropped', async () => {
  // Wrapped: 1 is the prefix, 2-3 the statements, 4 the empty line left by the
  // trailing newline, 5 the closing `})`.
  const messages = await jshMessages('const x = 1\nconst y = 2\n', [
    { ruleId: 'eol-last', severity: 1, message: 'Newline required', line: 5, endLine: 5 },
  ]);
  is(messages, []);
});

test('a fatal parse error is never dropped, even on a wrapper line', async () => {
  const messages = await jshMessages('const x = (\n', [
    { ruleId: null, severity: 2, message: 'Parsing error: Unexpected token', line: 1, fatal: true },
  ]);
  is(messages.length, 1);
  is(messages[0].fatal, true);
});

test('an ordinary body finding shifts back by the prefix line, column intact', async () => {
  const messages = await jshMessages('var a = 1\n', [
    { ruleId: 'semi', severity: 2, message: 'Missing semicolon', line: 2, column: 10, endLine: 2 },
  ]);
  is(messages[0].line, 1);
  is(messages[0].column, 10);
});

/* ------------------------- stdin is never written ------------------------- */

test('a command-substitution payload reaches the linter untouched', async () => {
  const nasty = 'const x = `$(touch /workspace/pwned)`;\n';
  const r = await runEslint({
    argv: ['--stdin', '--stdin-filename', 'src/$(id).js'],
    files: BASE_FILES,
    stdin: nasty,
  });
  is(r.lints[0].source, nasty);
  is(r.lints[0].filename, '/workspace/proj/src/$(id).js');
  is(r.read('/workspace/pwned'), undefined);
});

test('--fix with --stdin is refused rather than writing the virtual filename', async () => {
  // `--stdin-filename` selects a config; it is not a target. Writing to it would
  // replace a real file with the piped buffer.
  const r = await runEslint({
    argv: ['--stdin', '--stdin-filename', 'src/app.js', '--fix'],
    files: { ...BASE_FILES, '/workspace/proj/src/app.js': 'const real = 1;\n' },
    stdin: 'var piped = 1\n',
  });
  is(r.exitCode, 2);
  ok(/not available for piped-in code/.test(r.stderr));
  is(r.read('/workspace/proj/src/app.js'), 'const real = 1;\n');
  is(r.lints, [], 'it never reached the linter');
});

test('--fix-dry-run with --stdin prints the fixed buffer and writes nothing', async () => {
  const r = await runEslint({
    argv: ['--stdin', '--stdin-filename', 'src/app.js', '--fix-dry-run'],
    files: { ...BASE_FILES, '/workspace/proj/src/app.js': 'const real = 1;\n' },
    stdin: 'var piped = 1\n',
    fix: (source) => source.replace('1\n', '1;\n'),
  });
  is(r.stdout, 'var piped = 1;\n');
  is(r.read('/workspace/proj/src/app.js'), 'const real = 1;\n');
});

test('--stdin --fix-dry-run --json still emits exactly one JSON document', async () => {
  // Printing the fixed buffer after the document leaves stdout unparseable,
  // which breaks every machine consumer of a documented flag combination.
  const r = await runEslint({
    argv: ['--stdin', '--stdin-filename', 'src/app.js', '--fix-dry-run', '--json'],
    files: BASE_FILES,
    stdin: 'var piped = 1\n',
    fix: (source) => source.replace('1\n', '1;\n'),
  });
  const doc = JSON.parse(r.stdout);
  is(doc.results[0].output, 'var piped = 1;\n', 'the fix belongs in the document');
  is(r.stdout.trimEnd().split('\n').length, 1, 'one line, one document');
});

test('a bare --stdin creates no stdin.js placeholder', async () => {
  const r = await runEslint({ argv: ['--stdin'], files: BASE_FILES, stdin: 'var piped = 1\n' });
  is(r.lints[0].filename, '/workspace/proj/stdin.js');
  is(r.read('/workspace/proj/stdin.js'), undefined);
});

test('--stdin cannot be combined with file arguments', async () => {
  const r = await runEslint({ argv: ['--stdin', 'a.js'], files: BASE_FILES, stdin: 'x' });
  is(r.exitCode, 2);
  ok(/cannot be combined with file arguments/.test(r.stderr));
});

/* -------------------------------- package --------------------------------- */

test('package.json installs eslint as a SLICC 7 command with its dependencies', () => {
  const manifest = JSON.parse(read('package.json'));
  is(manifest.name, '@ai-ecoverse/eslint');
  is(manifest.bin, { eslint: 'scripts/eslint.jsh' });
  is(manifest.files, ['scripts', 'SKILL.md']);
  is(Object.keys(manifest.dependencies).sort(), ['eslint', 'minimatch']);
});

test('the bin target starts with the jsh hashbang', () => {
  ok(read('scripts/eslint.jsh').startsWith('#!/usr/bin/env jsh\n'));
});

test('SKILL.md drops the SLICC 6 keys and names the project-local install', () => {
  const skill = read('SKILL.md');
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)[1];
  ok(!/^command:/m.test(front));
  ok(!/^script:/m.test(front));
  ok(!/ipk|esbuild-wasm/.test(skill));
  ok(skill.includes('## Install (SLICC 7)'));
  ok(skill.includes('pnpm add -D eslint @eslint/js'));
});
