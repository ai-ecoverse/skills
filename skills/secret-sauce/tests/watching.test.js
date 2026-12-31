import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok } from 'tst';

const read = (rel) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
const SKILL = read('SKILL.md');
const OBSERVERS = read('references/observers.md');
const DOCS = [SKILL, OBSERVERS, read('references/har-filter.md')];

const blocks = (text, lang) =>
  [...text.matchAll(new RegExp(`\`\`\`${lang}\\n([\\s\\S]*?)\\n\`\`\``, 'g'))].map((m) => m[1]);
const watching = `${SKILL.slice(SKILL.indexOf('## Phase 3'), SKILL.indexOf('## Phase 4'))}\n${OBSERVERS}`;

test('no SLICC 6 command, file type or section is taught', () => {
  for (const doc of DOCS) {
    is(doc.match(/webhook (create|list|delete)|crontask|\.bsh|--scoop|SLICC 6/g), null);
  }
});

test('every lick is a webhook lick for the cone, from a source that has a webhook file', () => {
  const sources = [...watching.matchAll(/agent send cone --lick=webhook --source (\S+)/g)].map(
    (m) => m[1]
  );
  ok(sources.length >= 5, `found ${sources.length}`);
  is([...new Set(sources)].sort(), ['<name>`;', 'app-changes']);
  for (const doc of [SKILL, OBSERVERS]) {
    ok(doc.includes('> ~/.slicc/webhooks/app-changes.json'));
  }
  const files = blocks(watching, 'bash').flatMap(
    (b) => b.match(/(?<=echo ')\{.*?\}(?=' > )/g) || []
  );
  is(
    files.map((file) => JSON.parse(file).target),
    ['cone', 'cone']
  );
});

test('the gateway hook gets its secret on stdin, and messages stay quoted', () => {
  is(watching.match(/slicc ntfy hook add [^\n`]*/g)?.length, 2);
  is(watching.match(/hook add app-changes --secret-file -\)/g)?.length, 2);
  is(watching.match(/--secret[ =]/g), null);
  const raw = watching.match(/.\$NTFY_RAW./g);
  ok(raw.length >= 3);
  is([...new Set(raw)], ['"$NTFY_RAW"']);
});

test('crontab jobs are named and start with a schedule', () => {
  const jobs = blocks(OBSERVERS, 'crontab');
  is(
    jobs.map((job) => job.split('\n').map((line) => line.split(' ')[0])),
    [
      ['#', '@reboot'],
      ['#', '*/5'],
    ]
  );
});

function observe(times = 1) {
  const body = blocks(OBSERVERS, 'js').find((block) => block.includes('__slicc_observer'));
  ok(body, 'observer block present');
  const sent = [];
  const seen = {};
  const observer = (kind) =>
    class {
      constructor(fn) {
        seen[kind] = [...(seen[kind] || []), fn];
      }
      observe() {}
    };
  const window = {};
  const run = new Function(
    'window',
    'document',
    'performance',
    'MutationObserver',
    'PerformanceObserver',
    'send',
    body
  );
  for (let i = 0; i < times; i++) {
    run(
      window,
      { querySelector: (q) => (q === '[data-feed]' ? {} : null) },
      { timeOrigin: 1000 },
      observer('dom'),
      observer('net'),
      (payload) => sent.push(payload)
    );
  }
  return { sent, seen };
}

test('the observer sends events that are delivered once per change', () => {
  const { sent, seen } = observe();
  const item = {
    nodeType: 1,
    dataset: { id: '42' },
    textContent: 'New',
    matches: (q) => q === '[data-item]',
  };
  seen.dom[0]([{ addedNodes: [{ nodeType: 3 }, item, { ...item, matches: () => false }] }]);
  seen.net[0]({
    getEntries: () => [
      { name: 'https://app.example.com/api/v1/items?page=2', startTime: 5 },
      { name: 'https://app.example.com/logo.png', startTime: 6 },
    ],
  });
  is(sent, [
    { eventId: 'item:42', name: 'item-added', data: { id: '42', text: 'New' } },
    {
      eventId: 'api:1005',
      name: 'api-call',
      data: { url: 'https://app.example.com/api/v1/items?page=2' },
    },
  ]);
});

test('running the observer twice in a page installs it once', () => {
  const { seen } = observe(2);
  is([seen.dom.length, seen.net.length], [1, 1]);
});
