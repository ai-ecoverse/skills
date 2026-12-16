import fs from 'node:fs';
import path from 'node:path';
import test, { is, ok, rejects } from 'tst';

// Skill root when `tst` runs from the installed skill dir (CI + local harness).
// Avoid import.meta.url — some SLICC module graphs reject it when a CJS vendor
// package is pulled into the static import graph.
const ROOT = process.cwd();

// fountain-js is CJS with extensionless requires; SLICC's createRequire cannot
// resolve relative VFS paths. Load the vendor tree by eval, then inject Fountain
// into render-fountain.js the same way.
function loadCjsFromDir(dir, rel) {
  let full = path.join(dir, rel);
  if (!full.endsWith('.js') && !fs.existsSync(full)) full = `${full}.js`;
  const src = fs.readFileSync(full, 'utf8');
  const mod = { exports: {} };
  const req = (id) => {
    if (id.startsWith('./')) return loadCjsFromDir(dir, id.slice(2));
    throw new Error('unexpected require(' + id + ')');
  };
  new Function('require', 'module', 'exports', '__dirname', '__filename', src)(
    req,
    mod,
    mod.exports,
    path.dirname(full),
    full
  );
  return mod.exports;
}

function loadRenderFountain() {
  const Fountain = loadCjsFromDir(
    path.join(ROOT, 'assets/vendor/fountain-js'),
    'index.js'
  ).Fountain;
  const src = fs.readFileSync(path.join(ROOT, 'assets/render-fountain.js'), 'utf8');
  const module = { exports: {} };
  const req = (id) => {
    if (id === './vendor/fountain-js') return { Fountain };
    throw new Error('unexpected require(' + id + ')');
  };
  new Function('require', 'module', 'exports', src)(req, module, module.exports);
  return module.exports.renderFountain || module.exports;
}
const renderFountain = loadRenderFountain();

const source =
  'Title: Last Signal\nAuthor: Example Writer\n\nINT. OBSERVATORY - NIGHT #1#\n\nA **green light** blinks.\n\nMARA\n(quietly)\nSomebody is there.\n\nELI ^\nOr the machine is remembering.\n\n> CUT TO:\n\nEXT. MOUNTAIN - DAWN\n\n===\n\n[[private note]]\n\n/* omitted action */\n';

test('renders screenplay structure, emphasis, dual dialogue and stable review anchors', () => {
  const result = renderFountain(source, '/home/writer/draft.fountain');
  is(result.title, 'Last Signal');
  for (const expected of [
    'class="title-page"',
    'data-fountain-type="scene_heading"',
    'class="dialogue left"',
    'class="dialogue right"',
    'class="parenthetical"',
    'class="bold"',
    'data-fountain-type="page_break"',
    'data-scene="INT. OBSERVATORY - NIGHT"',
  ])
    ok(result.html.includes(expected), expected);
  ok(!result.html.includes('omitted action'));
  const ids = [...result.html.matchAll(/ id="(fountain-\d+)"/g)].map((m) => m[1]);
  is(new Set(ids).size, ids.length);
  is(renderFountain(source).html, renderFountain(source).html);
});

test('source HTML and scene numbers cannot inject executable markup', () => {
  const result = renderFountain(
    'Title: <img src=x onerror=alert(1)>\n\nINT. ROOM - DAY #" onmouseover="alert(1)#\n\n<script>alert(1)</script>\n'
  );
  ok(!result.html.includes('<script>'));
  ok(!result.html.includes('<img src=x'));
  ok(!result.html.includes('id="" onmouseover'));
  ok(result.html.includes('&lt;script&gt;'));
});

test('empty, CRLF, Unicode, forced headings and dialogue are handled', () => {
  is(renderFountain('', '/home/writer/empty.fountain').title, 'empty.fountain');
  const result = renderFountain('.雪の駅\r\n\r\n@ÉLISE\r\nBonjour.\r\n');
  ok(result.html.includes('data-fountain-type="scene_heading"'));
  ok(result.html.includes('雪の駅'));
  ok(result.html.includes('ÉLISE'));
});

const deliveryError =
  'review send: /home/writer/sprinkles/review does not exist. Run: review install';

async function run(args, delivery = 0, env = {}, panels = null) {
  const messages = [],
    spawned = [],
    output = [],
    stderr = [],
    written = [];
  const argv = ['node', '/custom/save-the-cat/scripts/fountain', ...args];
  argv.parseFlags = () => {
    const positional = [],
      flags = {};
    for (let i = 0; i < args.length; i++) {
      if (args[i].startsWith('--'))
        flags[args[i].slice(2)] = ['--json', '--help'].includes(args[i]) ? true : args[++i];
      else positional.push(args[i]);
    }
    return { positional, flags };
  };
  // Provide a full path surface — path.posix alone is undefined in SLICC's
  // path shim, which made path.resolve throw and every command exit 1.
  const pathStub = {
    resolve: (...parts) => {
      const joined = parts
        .filter((p) => p != null && p !== '')
        .map(String)
        .join('/');
      if (joined.startsWith('/')) return joined.replace(/\/+/g, '/');
      return ('/home/writer/' + joined).replace(/\/+/g, '/');
    },
    dirname: (p) => {
      const s = String(p);
      const i = s.lastIndexOf('/');
      return i <= 0 ? '/' : s.slice(0, i);
    },
    basename: (p) => String(p).split('/').pop(),
    join: (...parts) => parts.filter(Boolean).join('/').replace(/\/+/g, '/'),
    posix: null,
  };
  pathStub.posix = pathStub;
  const req = (id) => {
    // Node's fs semantics (slicc-jsh, SLICC 7): only fs.promises reads and
    // writes without a callback; SLICC 6 serves the same (ai-ecoverse/skills#487).
    if (id === 'fs')
      return {
        readFile: () => {
          throw new TypeError('The "cb" argument must be of type function. Received undefined');
        },
        writeFile: () => {
          throw new TypeError('The "cb" argument must be of type function. Received undefined');
        },
        promises: {
          readFile: async (_p, enc) => (enc === 'utf8' ? source : Buffer.from(source)),
          writeFile: async (...a) => written.push(a),
        },
      };
    if (id === 'path') return pathStub;
    if (id === '../assets/render-fountain.js') return { renderFountain };
    if (id === 'sliccy:exec')
      return {
        spawn: async (a) => {
          spawned.push(a);
          if (panels && a.join(' ') === 'panel list --json')
            return { exitCode: 0, stdout: JSON.stringify(panels), stderr: '' };
          return { exitCode: 0, stdout: '', stderr: '' };
        },
        start: (argv, opts = {}) => {
          const chunks = [];
          const call = { argv };
          let resolveDone;
          const done = new Promise((resolve) => {
            resolveDone = resolve;
          });
          return {
            stdin: {
              write: (chunk) => chunks.push(String(chunk)),
              end: () => {
                call.stdin = chunks.length ? chunks.join('') : opts.stdin;
                messages.push(call);
                resolveDone({
                  exitCode: delivery,
                  stdout: '',
                  stderr: delivery ? deliveryError : '',
                });
              },
            },
            kill: async () => true,
            done,
          };
        },
      };
    if (id === 'sliccy:cli')
      return {
        out: (v) => output.push(v),
        help: (v) => {
          output.push(v);
          const e = Error('help');
          e.name = 'NodeExitError';
          e.code = 0;
          throw e;
        },
        die: (m) => {
          const e = Error(m);
          e.name = 'NodeExitError';
          throw e;
        },
      };
    throw Error('Unexpected dependency: ' + id);
  };
  const program = fs
    .readFileSync(path.join(ROOT, 'scripts/fountain'), 'utf8')
    .replace(/^#![^\n]*/, '');
  try {
    await new (Object.getPrototypeOf(async function () {}).constructor)(
      'require',
      'process',
      program
    )(req, {
      argv,
      cwd: () => '/home/writer',
      env,
      stderr: { write: (v) => stderr.push(String(v)) },
    });
  } catch (err) {
    if (err?.name === 'NodeExitError' && err.code === 0)
      return { messages, spawned, output, stderr, written };
    err.calls = messages;
    throw err;
  }
  return { messages, spawned, output, stderr, written };
}

test('render --json returns a complete preview, without queue side effects', async () => {
  const r = await run(['render', 'draft.fountain', '--json']);
  is(r.output[0].path, '/home/writer/draft.fountain');
  is(r.output[0].format, 'fountain');
  is(r.messages.length, 0);
});

test('review queues the source through review send -, with the JSON on stdin only', async () => {
  const name = "a '$(echo test)'.fountain";
  const r = await run(['review', name]);
  is(r.spawned, [['panel', 'list', '--json']]);
  is(r.messages.length, 2);
  for (const call of r.messages) is(call.argv, ['review', 'send', '-']);
  const [item, open] = r.messages.map((call) => JSON.parse(call.stdin));
  is(item.action, 'ensure-item');
  is(item.path, '/home/writer/' + name);
  is(item.id, 'review:/home/writer/' + name);
  is(item.title, 'Last Signal');
  is(item.cone, undefined);
  is(open.action, 'open-file');
  is(open.path, item.path);
  is(open.id, item.id);
  is(r.output, ['Sent to Review: /home/writer/' + name]);
});

test('review --title and --json carry through the review send messages', async () => {
  const r = await run(['review', 'draft.fountain', '--title', 'Draft 2', '--json']);
  const [item, open] = r.messages.map((call) => JSON.parse(call.stdin));
  is(item.title, 'Draft 2');
  is(open.title, 'Draft 2');
  is(r.output.length, 1);
  is(r.output[0].id, 'review:/home/writer/draft.fountain');
  is(r.output[0].path, '/home/writer/draft.fountain');
});

test('a failed review send stops before open-file and says how to install the panel', async () => {
  const error = await run(['review', 'draft.fountain'], 2).then(
    () => null,
    (e) => e
  );
  ok(error, 'a failed delivery exits nonzero');
  is(error.calls.length, 1);
  is(JSON.parse(error.calls[0].stdin).action, 'ensure-item');
  ok(error.message.includes('review install && panel open sprinkle:review'), error.message);
  ok(error.message.includes(deliveryError), error.message);
  ok(!error.message.includes('sprinkle send'), error.message);
});

test('review stamps the filing cone from TMPDIR on ensure-item', async () => {
  const r = await run(['review', 'draft.fountain'], 0, { TMPDIR: '/tmp/cone-helix' });
  const item = JSON.parse(r.messages[0].stdin);
  is(item.action, 'ensure-item');
  is(item.cone, 'cone-helix');
  const open = JSON.parse(r.messages[1].stdin);
  is(open.action, 'open-file');
  is(open.cone, undefined);
});

test('help names the review send route and the panel install', async () => {
  const r = await run(['--help']);
  ok(r.output[0].includes('review install && panel open sprinkle:review'), r.output[0]);
  ok(!r.output[0].includes('sprinkle send'), r.output[0]);
});

test('render refuses to overwrite its Fountain source', async () => {
  await rejects(
    () => run(['render', 'draft.fountain', '--out', 'draft.fountain']),
    /different output path/
  );
});

const reviewPanel = (open) => [
  { id: 'files', kind: 'surface', open: true },
  { id: 'sprinkle:cone/review', kind: 'sprinkle', open },
];

test('review says when the Review panel is closed, and stays quiet when it is open', async () => {
  const closed = await run(['review', 'draft.fountain'], 0, {}, reviewPanel(false));
  is(closed.output, ['Sent to Review: /home/writer/draft.fountain']);
  is(closed.stderr.length, 1);
  ok(closed.stderr[0].includes('panel open sprinkle:review'), closed.stderr[0]);
  const open = await run(['review', 'draft.fountain'], 0, {}, reviewPanel(true));
  is(open.stderr, []);
  const json = await run(['review', 'draft.fountain', '--json'], 0, {}, reviewPanel(false));
  is(json.output[0].panelOpen, false);
  is(json.stderr, []);
  const unknown = await run(['review', 'draft.fountain', '--json']);
  is(unknown.output[0].panelOpen, null);
});
