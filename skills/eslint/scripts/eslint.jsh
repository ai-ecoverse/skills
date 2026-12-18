#!/usr/bin/env jsh
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const fs = require('fs');
const { pathToFileURL } = require('url');

const INSTALL_HINT = "cd /opt/user && pnpm add <this skill's folder>";

const CONFIG_NAMES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
];

const DEFAULT_EXTENSIONS = [
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.jsh',
  '.bsh',
];

// `.jsh`/`.bsh` run as an AsyncFunction body, so top-level `await` AND
// top-level `return` are valid. Espree parses a bare body as a module and
// reports a fatal "'return' outside of function", so the body is wrapped
// before ESLint sees it. The prefix is exactly ONE line ending in a newline
// and adds no indentation, so a message's column is already correct and only
// its line needs shifting by 1. Follows `jsh-biome-source.ts`.
//
// The function is ANONYMOUS, unlike the biome shim's: a linter reports on the
// scaffold, and a named declaration is a real unused binding, so `no-unused-vars`
// (in `@eslint/js`'s `recommended`) flagged `'__slicc' is defined but never
// used` against line 1 of an otherwise-clean script. No wrapper is entirely
// invisible to every rule, so `isWrapperOnly` below also drops findings that
// live only in the scaffold.
const WRAP_PREFIX = '(async function () {\n';
const WRAP_SUFFIX = '\n})';

const HELP = `eslint - lint JavaScript/TypeScript in the VFS with ESLint

Usage:
  eslint [options] [files|dirs...]
  echo "code" | eslint --stdin --stdin-filename <path>

Options:
  -c, --config <file>       Use this flat config instead of discovery
  --no-config-lookup        Do not search for a config file
  --rule <json>             Inline rules, e.g. --rule '{"semi":"error"}'
  --fix                     Apply fixes to files
  --fix-dry-run             Report what --fix would produce; write nothing
  -f, --format <name>       stylish (default), json, or compact
  --json                    Alias for --format json
  --ext <.a,.b>             Extensions to collect when walking a directory
  --max-warnings <n>        Exit 1 when warnings exceed n (-1 disables)
  --quiet                   Report errors only, and ignore --max-warnings
  --stdin                   Lint stdin
  --stdin-filename <path>   Virtual path for stdin (selects the config entry)
  -h, --help                Show this help
  -v, --version             Show the installed eslint version

Configuration:
  Flat config only. Without --config, discovery starts at the first target's
  directory (the cwd for stdin) and walks toward /, taking the first
  ${CONFIG_NAMES.join(', ')}.
  A .ts config needs a loader ESLint resolves itself and is not supported here.

  Top-level ignores-only config entries are applied by this wrapper, because
  Linter.verify does not honor global ignores. node_modules and .git are always
  skipped when walking a directory.

Exit codes:
  0  No errors (and warnings within --max-warnings)
  1  Lint errors, or warnings over --max-warnings
  2  Usage error, missing config, missing packages, or a runtime failure

Install:
  ${INSTALL_HINT}
  A config that imports packages (@eslint/js, eslint/config, plugins, globals)
  resolves them from the project, so install them there:
  cd <project> && pnpm add -D eslint @eslint/js
`;

// `eslint: <message>`, not `Error: <message>`: this command stands in for a
// real CLI, and an agent that has seen ESLint output should recognize its
// diagnostics verbatim.
function fail(message, code) {
  cli.die(message, { prefix: 'eslint', exitCode: code === undefined ? 2 : code });
}

/* ------------------------------- arg parsing ------------------------------ */

function optionValue(args, i, flag) {
  const v = args[i + 1];
  if (typeof v !== 'string' || (v.startsWith('-') && v !== '-')) {
    throw new Error(`${flag} requires a value`);
  }
  return v;
}

function parseArgs(args) {
  const out = {
    paths: [],
    config: null,
    configLookup: true,
    rules: null,
    fix: false,
    fixDryRun: false,
    format: 'stylish',
    extensions: DEFAULT_EXTENSIONS,
    maxWarnings: -1,
    quiet: false,
    stdin: false,
    stdinFilename: null,
    help: args.length === 0,
    version: false,
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-h' || a === '--help') out.help = true;
    else if (a === '-v' || a === '--version') out.version = true;
    else if (a === '--fix') out.fix = true;
    else if (a === '--fix-dry-run') out.fixDryRun = true;
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--stdin') out.stdin = true;
    else if (a === '--no-config-lookup') out.configLookup = false;
    else if (a === '-c' || a === '--config') out.config = optionValue(args, i++, a);
    else if (a.startsWith('--config=')) out.config = a.slice('--config='.length);
    else if (a === '--rule') out.rules = parseRules(optionValue(args, i++, a));
    else if (a.startsWith('--rule=')) out.rules = parseRules(a.slice('--rule='.length));
    else if (a === '-f' || a === '--format') out.format = optionValue(args, i++, a);
    else if (a.startsWith('--format=')) out.format = a.slice('--format='.length);
    // Repo convention: every command answers `--json`. Here it is the machine
    // reporter, so it is exactly `--format json` rather than a second shape.
    else if (a === '--json') out.format = 'json';
    else if (a === '--ext') out.extensions = parseExtensions(optionValue(args, i++, a));
    else if (a.startsWith('--ext=')) out.extensions = parseExtensions(a.slice('--ext='.length));
    else if (a === '--max-warnings') out.maxWarnings = parseCount(optionValue(args, i++, a), a);
    else if (a.startsWith('--max-warnings=')) {
      out.maxWarnings = parseCount(a.slice('--max-warnings='.length), '--max-warnings');
    } else if (a === '--stdin-filename') out.stdinFilename = optionValue(args, i++, a);
    else if (a.startsWith('--stdin-filename=')) {
      out.stdinFilename = a.slice('--stdin-filename='.length);
    } else if (a.startsWith('-')) throw new Error(`unknown option: ${a}`);
    else out.paths.push(a);
  }
  if (out.fix && out.fixDryRun) throw new Error('--fix and --fix-dry-run cannot be used together');
  if (out.stdinFilename) out.stdin = true;
  // Piped code has no file to write back to, so the real CLI refuses rather
  // than guessing. Without this, `--fix` would target the VIRTUAL stdin
  // filename and overwrite whatever real file it names.
  if (out.stdin && out.fix) {
    throw new Error(
      'The --fix option is not available for piped-in code; use --fix-dry-run instead.'
    );
  }
  if (!['stylish', 'json', 'compact'].includes(out.format)) {
    throw new Error(`unknown formatter: ${out.format} (expected stylish, json, or compact)`);
  }
  return out;
}

function parseRules(json) {
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new Error(`--rule is not valid JSON: ${e.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--rule must be a JSON object of ruleId -> severity/options');
  }
  return parsed;
}

function parseExtensions(value) {
  const list = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('.') ? s : `.${s}`));
  if (list.length === 0) throw new Error('--ext requires at least one extension');
  return list;
}

function parseCount(value, flag) {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`${flag} requires an integer`);
  return n;
}

/* ------------------------------ path helpers ------------------------------ */

function dirOf(path) {
  const i = path.lastIndexOf('/');
  if (i <= 0) return '/';
  return path.slice(0, i);
}

function resolvePath(path) {
  const abs = path.startsWith('/') ? path : `${process.cwd().replace(/\/$/, '')}/${path}`;
  const parts = [];
  for (const seg of abs.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return `/${parts.join('/')}`;
}

async function statOrNull(path) {
  try {
    return await fs.promises.stat(path);
  } catch {
    return null;
  }
}

function hasLintableExtension(path, extensions) {
  return extensions.some((ext) => path.endsWith(ext));
}

async function walkDir(dir, extensions, out) {
  const names = await fs.promises.readdir(dir);
  for (const name of names) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = dir === '/' ? `/${name}` : `${dir}/${name}`;
    const st = await statOrNull(full);
    if (!st) continue;
    if (st.isDirectory()) await walkDir(full, extensions, out);
    else if (hasLintableExtension(full, extensions)) out.push(full);
  }
}

/**
 * Expand file/dir arguments into a sorted, deduped list of concrete files.
 * `explicit` records whether a path was NAMED on the command line rather than
 * found by walking a directory — the two are reported differently when the
 * config ignores the file.
 */
async function expandTargets(paths, extensions) {
  const explicit = new Set();
  const walked = [];
  const missing = [];
  for (const raw of paths) {
    const abs = resolvePath(raw);
    const st = await statOrNull(abs);
    if (!st) {
      missing.push(raw);
      continue;
    }
    if (st.isDirectory()) await walkDir(abs, extensions, walked);
    else explicit.add(abs);
  }
  const all = [...new Set([...explicit, ...walked])].sort();
  return { files: all.map((path) => ({ path, explicit: explicit.has(path) })), missing };
}

/* ---------------------------- config discovery ---------------------------- */

async function discoverConfig(startDir) {
  let dir = startDir;
  for (;;) {
    for (const name of CONFIG_NAMES) {
      const candidate = dir === '/' ? `/${name}` : `${dir}/${name}`;
      const st = await statOrNull(candidate);
      if (st && !st.isDirectory()) return candidate;
    }
    if (dir === '/') return null;
    dir = dirOf(dir);
  }
}

/* --------------------------------- linting -------------------------------- */

function packageName(spec) {
  if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('file:')) return null;
  return spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
}

function missingPackage(error) {
  const m = String(error?.message ?? '').match(/Cannot find (?:module|package) '([^']+)'/);
  return m ? packageName(m[1]) : null;
}

function dependency(name) {
  try {
    return require(name);
  } catch (e) {
    const missing = missingPackage(e);
    fail(
      missing === null
        ? `could not load ${name}: ${e.message}`
        : `${missing} is not installed with this command (reinstall it: ${INSTALL_HINT})`,
      2
    );
  }
}

async function loadConfig(configPath) {
  try {
    return await import(pathToFileURL(configPath).href);
  } catch (e) {
    const missing = missingPackage(e);
    fail(
      missing === null
        ? `${configPath}: ${e.message}`
        : `${configPath} imports ${missing}, which is not installed in the project ` +
            `(run: cd ${dirOf(configPath)} && pnpm add -D ${missing})`,
      2
    );
  }
}

function asConfigArray(value) {
  const unwrapped = value && value.default !== undefined ? value.default : value;
  if (unwrapped === null || unwrapped === undefined) return [];
  return Array.isArray(unwrapped) ? unwrapped.flat(Infinity) : [unwrapped];
}

function globalIgnoresOf(configArray) {
  const patterns = [];
  for (const entry of configArray) {
    if (!entry || typeof entry !== 'object') continue;
    if (!Array.isArray(entry.ignores)) continue;
    const significant = Object.keys(entry).filter((k) => k !== 'name');
    if (significant.length === 1 && significant[0] === 'ignores') patterns.push(...entry.ignores);
  }
  return patterns;
}

function relativeTo(base, path) {
  const prefix = base === '/' ? '/' : `${base}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function isGloballyIgnored(path, ctx) {
  if (ctx.globalIgnores.length === 0) return false;
  const rel = relativeTo(ctx.basePath, path);
  let ignored = false;
  for (const pattern of ctx.globalIgnores) {
    if (typeof pattern !== 'string') continue;
    const negated = pattern.startsWith('!');
    const body = negated ? pattern.slice(1) : pattern;
    const expanded = body.endsWith('/') ? `${body}**` : body;
    const hit =
      ctx.minimatch(rel, expanded, { dot: true }) ||
      ctx.minimatch(rel, `${expanded}/**`, { dot: true });
    if (hit) ignored = !negated;
  }
  return ignored;
}

function shouldWrap(path) {
  return path.endsWith('.jsh') || path.endsWith('.bsh');
}

function unwrap(text) {
  if (!text.startsWith(WRAP_PREFIX) || !text.endsWith(WRAP_SUFFIX)) return null;
  return text.slice(WRAP_PREFIX.length, text.length - WRAP_SUFFIX.length);
}

function lintOne(file, ctx) {
  const { linter, configArray } = ctx;
  const wrap = shouldWrap(file.path);
  const source = wrap ? WRAP_PREFIX + file.source + WRAP_SUFFIX : file.source;
  const result = { path: file.path, messages: [], output: null, wrapUnfixable: false };
  const suffixLine = file.source.split('\n').length + 2;
  const isWrapperOnly = (m) => {
    if (m.fatal) return false;
    const start = typeof m.line === 'number' ? m.line : 1;
    const end = typeof m.endLine === 'number' ? m.endLine : start;
    return (start === 1 && end === 1) || (start >= suffixLine && end >= suffixLine);
  };
  const shiftLines = (messages) => {
    if (!wrap) return messages;
    return messages
      .filter((m) => !isWrapperOnly(m))
      .map((m) => {
        const shifted = { ...m };
        if (typeof shifted.line === 'number') shifted.line = Math.max(1, shifted.line - 1);
        if (typeof shifted.endLine === 'number') shifted.endLine = Math.max(1, shifted.endLine - 1);
        return shifted;
      });
  };

  if (ctx.fix) {
    const fixed = linter.verifyAndFix(source, configArray, file.path);
    result.messages = shiftLines(fixed.messages);
    if (fixed.fixed) {
      if (!wrap) {
        result.output = fixed.output;
      } else {
        const candidate = unwrap(fixed.output);
        if (candidate === null) {
          result.wrapUnfixable = true;
          result.messages = shiftLines(linter.verify(source, configArray, file.path));
        } else {
          result.output = candidate;
        }
      }
    }
  } else {
    result.messages = shiftLines(linter.verify(source, configArray, file.path));
  }
  return result;
}

async function lintAll(files, ctx) {
  const results = [];
  for (const file of files) {
    if (isGloballyIgnored(file.path, ctx)) {
      if (file.explicit) {
        results.push({
          path: file.path,
          messages: [
            {
              ruleId: null,
              severity: 1,
              message: 'File ignored because of a matching ignore pattern.',
              line: 0,
              column: 0,
            },
          ],
          output: null,
          wrapUnfixable: false,
        });
      }
      continue;
    }
    const source =
      file.source === null ? await fs.promises.readFile(file.path, 'utf8') : file.source;
    results.push(lintOne({ path: file.path, source }, ctx));
  }
  return results;
}

/* -------------------------------- reporting ------------------------------- */

function severityName(severity) {
  return severity === 2 ? 'error' : 'warning';
}

function pad(value, width) {
  const s = String(value);
  return s.length >= width ? s : ' '.repeat(width - s.length) + s;
}

// Color is applied only in the stylish reporter: `compact` is a grep target and
// `json` is a data stream, so neither may carry escapes. `sliccy:color` is a set
// of identity functions when stdout is not a TTY, so this stays safe to pipe.
function formatStylish(results, totals) {
  const lines = [];
  for (const result of results) {
    if (result.messages.length === 0) continue;
    lines.push(color.bold(color.cyan(result.path)));
    const posWidth = Math.max(
      ...result.messages.map((m) => `${m.line ?? 0}:${m.column ?? 0}`.length)
    );
    for (const m of result.messages) {
      const pos = `${m.line ?? 0}:${m.column ?? 0}`;
      const kind = severityName(m.severity);
      const painted = m.severity === 2 ? color.red(kind.padEnd(7)) : color.yellow(kind.padEnd(7));
      const rule = m.ruleId ?? '';
      lines.push(
        `  ${color.dim(pad(pos, posWidth))}  ${painted}  ${m.message}` +
          (rule ? `  ${color.dim(rule)}` : '')
      );
    }
    lines.push('');
  }
  if (totals.problems > 0) {
    const mark = totals.errors > 0 ? '\u2716' : '\u26a0';
    const summary =
      `${mark} ${totals.problems} problem${totals.problems === 1 ? '' : 's'} ` +
      `(${totals.errors} error${totals.errors === 1 ? '' : 's'}, ` +
      `${totals.warnings} warning${totals.warnings === 1 ? '' : 's'})`;
    lines.push(totals.errors > 0 ? color.red(summary) : color.yellow(summary));
    if (totals.fixableErrors > 0 || totals.fixableWarnings > 0) {
      lines.push(
        color.dim(
          `  ${totals.fixableErrors} error${totals.fixableErrors === 1 ? '' : 's'} and ` +
            `${totals.fixableWarnings} warning${totals.fixableWarnings === 1 ? '' : 's'} ` +
            'potentially fixable with the `--fix` option.'
        )
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

function formatCompact(results) {
  const lines = [];
  for (const result of results) {
    for (const m of result.messages) {
      const rule = m.ruleId ? ` (${m.ruleId})` : '';
      lines.push(
        `${result.path}: line ${m.line ?? 0}, col ${m.column ?? 0}, ` +
          `${severityName(m.severity)} - ${m.message}${rule}`
      );
    }
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function formatJson(results, totals) {
  return `${JSON.stringify({
    summary: {
      errors: totals.errors,
      warnings: totals.warnings,
      filesLinted: results.length,
      fixedFiles: totals.fixedFiles,
    },
    results: results.map((r) => ({
      filePath: r.path,
      messages: r.messages,
      errorCount: r.messages.filter((m) => m.severity === 2).length,
      warningCount: r.messages.filter((m) => m.severity === 1).length,
      // Real ESLint's JSON formatter carries the fixed source in `output`, and
      // so must this one: the alternative is printing the buffer after the
      // document, which leaves stdout unparseable.
      ...(r.output === null ? {} : { output: r.output }),
    })),
  })}\n`;
}

function tally(results) {
  const totals = {
    errors: 0,
    warnings: 0,
    problems: 0,
    fixableErrors: 0,
    fixableWarnings: 0,
    fixedFiles: 0,
  };
  for (const result of results) {
    for (const m of result.messages) {
      totals.problems++;
      if (m.severity === 2) {
        totals.errors++;
        if (m.fix) totals.fixableErrors++;
      } else {
        totals.warnings++;
        if (m.fix) totals.fixableWarnings++;
      }
    }
    if (result.output !== null) totals.fixedFiles++;
  }
  return totals;
}

/* ---------------------------------- main ---------------------------------- */

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (e) {
  fail(e.message, 2);
}

if (args.help) cli.help(HELP);

// `--version` reads the installed package and needs no config or targets, so
// it answers before target/config resolution (which would have nothing to
// resolve against).
if (args.version) {
  console.log(dependency('eslint/universal').Linter.version);
  process.exit(0);
}

// stdin and file targets are mutually exclusive, as in the real CLI.
if (args.stdin && args.paths.length > 0) {
  fail('--stdin cannot be combined with file arguments', 2);
}
if (!args.stdin && args.paths.length === 0) {
  fail('no files or directories specified (use --help for usage)', 2);
}

/**
 * Where config discovery starts. For a DIRECTORY target that is the directory
 * itself, not its parent — `eslint .` in a project root must find that root's
 * own config, and starting one level up would walk straight past it.
 */
async function configSearchStart() {
  if (args.stdin) {
    return args.stdinFilename ? dirOf(resolvePath(args.stdinFilename)) : resolvePath('.');
  }
  const first = resolvePath(args.paths[0]);
  const st = await statOrNull(first);
  return st?.isDirectory() ? first : dirOf(first);
}

const searchFrom = await configSearchStart();

let configPath = null;
if (args.config !== null) {
  configPath = resolvePath(args.config);
  const st = await statOrNull(configPath);
  if (!st || st.isDirectory()) {
    fail(`--config ${args.config}: no such file`, 2);
  }
} else if (args.configLookup) {
  configPath = await discoverConfig(searchFrom);
}

if (configPath !== null && /\.[cm]?ts$/.test(configPath)) {
  fail(
    `${configPath}: TypeScript flat configs need a loader that is not available here; ` +
      'use a .js/.mjs/.cjs config or pass --config',
    2
  );
}

if (configPath === null && args.rules === null) {
  fail(
    `no flat config found from ${searchFrom} (looked for ${CONFIG_NAMES.join(', ')}); ` +
      'pass --config <file>, or --no-config-lookup with --rule',
    2
  );
}

const inputs = [];
let missing = [];
if (args.stdin) {
  const stdinText = await new Promise((resolve) => {
    let buf = '';
    process.stdin.on('data', (chunk) => {
      buf += chunk;
    });
    process.stdin.on('end', () => resolve(buf));
  });
  inputs.push({
    path: resolvePath(args.stdinFilename ?? 'stdin.js'),
    source: stdinText,
    explicit: true,
  });
} else {
  let expanded;
  try {
    expanded = await expandTargets(args.paths, args.extensions);
  } catch (e) {
    // An unreadable directory must not be reported as an empty one, or a tree
    // that was never inspected looks like a tree with nothing wrong in it.
    fail(`could not read the target tree: ${e.message}`, 2);
  }
  missing = expanded.missing;
  for (const target of expanded.files) {
    inputs.push({ path: target.path, source: null, explicit: target.explicit });
  }
}

for (const name of missing) console.error(`eslint: ${name}: no such file or directory`);

if (inputs.length === 0) {
  if (missing.length > 0) process.exit(2);
  console.error('eslint: no lintable files found');
  process.exit(0);
}

const { Linter } = dependency('eslint/universal');
const { minimatch } = dependency('minimatch');
const configArray = asConfigArray(configPath === null ? null : await loadConfig(configPath));
if (args.rules) {
  configArray.push(
    configPath === null
      ? { files: args.extensions.map((ext) => `**/*${ext}`), rules: args.rules }
      : { rules: args.rules }
  );
}
if (configArray.length === 0) fail('empty configuration: nothing to lint with', 2);

const basePath = configPath === null ? searchFrom : dirOf(configPath);
const results = await lintAll(inputs, {
  linter: new Linter({ cwd: basePath }),
  configArray,
  globalIgnores: globalIgnoresOf(configArray),
  basePath,
  minimatch,
  fix: args.fix || args.fixDryRun,
});

// A fatal parse error arrives as a message with no ruleId; keep it visible even
// under --quiet, where it would otherwise be filtered out as a warning.
if (args.quiet) {
  for (const result of results) {
    result.messages = result.messages.filter((m) => m.severity === 2 || m.ruleId === null);
  }
}

// Never for stdin: `result.path` is then the VIRTUAL `--stdin-filename`, chosen
// only so config `files`/`ignores` can select a config, and writing to it would
// overwrite a real project file with a piped buffer (or create `stdin.js`).
// `--fix` with stdin is rejected outright; `--fix-dry-run` prints instead.
if (args.fix && !args.stdin) {
  for (const result of results) {
    if (result.output !== null) await fs.promises.writeFile(result.path, result.output);
  }
}
for (const result of results) {
  if (result.wrapUnfixable) {
    console.error(
      `eslint: ${result.path}: fixes rewrote the script wrapper, so the file was left unchanged`
    );
  }
}

const totals = tally(results);

if (args.format === 'json') process.stdout.write(formatJson(results, totals));
else if (args.format === 'compact') process.stdout.write(formatCompact(results));
else {
  const text = formatStylish(results, totals);
  if (text) process.stdout.write(text);
}

// The JSON reporter already carried `output`, and stdout must stay a single
// document, so this reporting step belongs to the text reporters only.
if (args.fixDryRun && args.format !== 'json') {
  for (const result of results) {
    if (result.output === null) continue;
    // Piped code has no file to rewrite, so the fixed buffer IS the result —
    // print it, the way the real CLI does for `--stdin --fix-dry-run`.
    if (args.stdin) process.stdout.write(result.output);
    else console.error(`eslint: ${result.path}: --fix would rewrite`);
  }
}

if (missing.length > 0) process.exit(2);
if (totals.errors > 0) process.exit(1);
if (!args.quiet && args.maxWarnings >= 0 && totals.warnings > args.maxWarnings) {
  console.error(
    `eslint: ${totals.warnings} warning${totals.warnings === 1 ? '' : 's'} ` +
      `exceeded the --max-warnings limit of ${args.maxWarnings}`
  );
  process.exit(1);
}
process.exit(0);
