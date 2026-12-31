import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const SKILL = read('SKILL.md');
const FILTER_DOC = read('references/har-filter.md');

function section(text, start, end) {
  const from = text.indexOf(start);
  if (from < 0) return '';
  const to = end ? text.indexOf(end, from + start.length) : -1;
  return text.slice(from, to < 0 ? undefined : to);
}

const HAR = section(SKILL, '### HAR capture', '## Phase 2');

const refused = (glob) => glob.includes('=>') || glob.includes('function') || glob.includes(';');

test('every record and har-start filter in SKILL.md is a URL glob', () => {
  const globs = [...HAR.matchAll(/--filter='([^']*)'/g)].map((m) => m[1]);
  ok(globs.length >= 2, `found ${globs.length} globs`);
  is(globs.filter(refused), []);
  is(HAR.match(/--filter="/g), null);
  ok(/playwright-cli -s capture record \S+ --filter='[^']+' --content embed/.test(HAR));
});

test('the holder keeps stdin open and is stopped in the same session', () => {
  ok(/^d=\$\(mktemp -d\)\n\(sleep \d+ \| playwright-cli -s capture record /m.test(HAR));
  is(HAR.match(/"\$d\/har-events\.jsonl"/g)?.length, 3);
  ok(/> "\$d\/har-events\.jsonl" 2>&1 &\)/.test(HAR));
  ok(
    /do \[ -s "\$d\/har-events\.jsonl" \] && break; sleep 1; done; head -1 "\$d\/har-events\.jsonl"/.test(
      HAR
    )
  );
  is((SKILL + FILTER_DOC).match(/\/tmp\//g), null);
  ok(HAR.includes('playwright-cli -s capture stop-recording'));
  ok(HAR.includes('playwright-cli -s capture har-stop'));
  ok(
    /Run `d=\$\(mktemp -d\)` again[^`]*`\$d`\), then hold `har-start [^`]*"\$d\/capture\.har"`/.test(
      HAR
    )
  );
  ok(/Run `d=\$\(mktemp -d\)`[\s\S]*`node "\$d\/api-calls\.js"/.test(FILTER_DOC));
  ok(HAR.includes('--include-credentials'));
});

test('the HAR is where record writes it: the path in its events, under the user config dir', () => {
  ok(HAR.includes('at the `path` both events name'));
  ok(HAR.includes('~/.config/slicc/playwright-cli/recordings/<recordingId>/'));
  is((SKILL + FILTER_DOC).match(/(^|[^i])\/recordings\//gm), null);
});

test('har-filter.md lists only globs that playwright-cli accepts', () => {
  const globs = [...FILTER_DOC.matchAll(/\| `'([^']+)'` \|/g)].map((m) => m[1]);
  ok(globs.length >= 4, `found ${globs.length} globs`);
  is(globs.filter(refused), []);
  ok(globs.some((glob) => glob.startsWith('!')));
});

function apiCalls(entries) {
  const script = /```js\n([\s\S]*?)\n```/.exec(FILTER_DOC)?.[1];
  ok(script, 'script block present');
  const printed = [];
  new Function('require', 'process', 'console', script)(
    (id) => {
      is(id, 'node:fs');
      return { readFileSync: () => JSON.stringify({ log: { version: '1.2', entries } }) };
    },
    { argv: ['node', 'api-calls.js', 'recording.har'] },
    { log: (...words) => printed.push(words.join(' ')) }
  );
  return printed;
}

test('the script for finished recordings keeps API calls and drops noise', () => {
  const entry = (url, mimeType, method = 'GET') => ({
    request: { method, url },
    response: { status: 200, headers: [], content: { mimeType } },
  });
  is(
    apiCalls([
      entry('https://app.example.com/data', 'application/json; charset=utf-8'),
      entry('https://app.example.com/problem', 'application/problem+json'),
      entry('https://app.example.com/logo.png', 'image/png'),
      entry('https://app.example.com/api/logo.png', 'image/png'),
      entry('https://www.google-analytics.com/collect', 'application/json'),
      entry('https://app.example.com/api/items', 'text/plain', 'POST'),
      entry('https://app.example.com/', 'text/html'),
      { request: { method: 'GET', url: 'https://app.example.com/api/x' } },
      { ...entry('https://app.example.com/v2/x'), response: { status: 204, headers: [] } },
    ]),
    [
      '200 GET https://app.example.com/data',
      '200 GET https://app.example.com/problem',
      '200 POST https://app.example.com/api/items',
      '204 GET https://app.example.com/v2/x',
    ]
  );
});
