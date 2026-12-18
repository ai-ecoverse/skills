#!/usr/bin/env jsh
const fs = require('fs');
const browser = require('sliccy:browser');
const cli = require('sliccy:cli');
const {
  THEMES,
  RENDER_TIMEOUT_MS,
  awaitRender,
  closeTab,
  parseArgs,
  pageHtml,
  writePage,
  checkSvg,
} = require('./render-page.js');

const BUNDLE = 'mermaid/dist/mermaid.min.js';
const NEW_TAB = /(?!)/;
const P = { prefix: 'mermaid' };

const HELP = `
mermaid — render a Mermaid diagram to SVG

USAGE
  mermaid render [file|-] [-o out.svg] [--theme name]
  mermaid [file] [-o out.svg] [--theme name]

  With no file, or with -, the diagram is read from stdin.
  A bare path is the same as "mermaid render <path>".

FLAGS
  -o, --output <path>   Write the SVG here. Otherwise it is printed.
  --theme <name>        default, neutral, dark, forest, or base
  -h, --help            Show this help

REQUIRES
  A browser that sliccy:browser reaches. The mermaid npm package comes
  with this skill's package.

The diagram runs in a new browser tab under Mermaid's strict security
level, then the tab is closed. A diagram that fails to parse exits 1 and
prints Mermaid's own message.
`.trim();

function readStdin() {
  if (process.stdin?.isTTY) return '';
  return fs.readFileSync(0, 'utf8');
}

async function readDiagram(file) {
  if (file === '-') return readStdin();
  if (!fs.existsSync(file)) cli.die(`no such file: ${file}`, P);
  return await fs.promises.readFile(file, 'utf8');
}

function bundlePath() {
  try {
    return require.resolve(BUNDLE);
  } catch {
    return null;
  }
}

async function renderInBrowser(html) {
  let tab;
  try {
    tab = await browser.ensureTab('about:blank', { matchUrl: NEW_TAB });
  } catch (err) {
    return { status: 'err', text: `could not open a browser tab: ${err?.message || err}` };
  }
  let result;
  try {
    await browser.eval(tab, writePage(html));
    result = await browser.evalAsync(tab, awaitRender);
  } catch (err) {
    result = { status: 'err', text: err?.message || String(err) };
  }
  await browser.eval(tab, closeTab).catch(() => {});
  if (typeof result === 'string') {
    try {
      result = JSON.parse(result);
    } catch {}
  }
  return result;
}

function svgFrom(result) {
  if (!result || typeof result !== 'object') cli.die('the browser returned nothing', P);
  if (result.status === 'pending') {
    cli.die(`the diagram did not finish rendering within ${RENDER_TIMEOUT_MS / 1000}s`, P);
  }
  if (result.status !== 'ok') cli.die(result.text || 'render failed', P);
  const problem = checkSvg(result.text);
  if (problem) cli.die(problem, P);
  return result.text;
}

function inputFile(positional, flags) {
  const first = positional[0];
  if (first === 'help') return { help: true };
  if (!first) return { file: '-', helpWhenEmpty: !flags.output && !flags.theme };
  if (first === 'render') {
    if (positional.length > 2) return { error: 'mermaid: too many arguments' };
    return { file: positional[1] || '-' };
  }
  if (positional.length > 1) return { error: 'mermaid: too many arguments' };
  return { file: first };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.flags?.help) cli.help(HELP);
  if (parsed.error) cli.die(parsed.error, { prefix: '', exitCode: 2 });
  const { flags, positional } = parsed;
  const input = inputFile(positional, flags);
  if (input.help) cli.help(HELP);
  if (input.error) cli.die(input.error, { prefix: '', exitCode: 2 });

  const theme = flags.theme || 'default';
  if (!THEMES.includes(theme)) {
    cli.die(`unknown theme: ${theme} (use ${THEMES.join(', ')})`, { ...P, exitCode: 2 });
  }

  const source = String(await readDiagram(input.file));
  if (!source.trim() && input.helpWhenEmpty) cli.help(HELP);
  if (!source.trim()) cli.die('no diagram on stdin or in the file', P);

  const file = bundlePath();
  if (!file || !fs.existsSync(file)) {
    cli.die(`${BUNDLE} is missing. Reinstall this skill's package with pnpm add.`, P);
  }
  const bundle = await fs.promises.readFile(file, 'utf8');
  const svg = svgFrom(await renderInBrowser(pageHtml({ source, theme, bundle })));
  if (flags.output) {
    await fs.promises.writeFile(flags.output, svg);
    console.log(flags.output);
    return;
  }
  console.log(svg);
}

try {
  await main();
} catch (err) {
  cli.die(err?.message || String(err), P);
}
