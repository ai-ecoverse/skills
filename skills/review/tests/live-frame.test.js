import test, { is, ok } from 'tst';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const template = fs.readFileSync(path.join(__dirname, '../templates/review.shtml'), 'utf8');
function extract(start, end) {
  const a = template.indexOf(start),
    b = template.indexOf(end, a);
  ok(a >= 0 && b > a, `shipped ${start} is present`);
  return template.slice(a, b);
}

function live(notes, frameApi) {
  return new Function(
    'slicc',
    'annotations',
    'let liveFrame = null;\n' +
      extract('function liveFrames()', 'async function openLiveFrame(') +
      '\nreturn { liveFrames, liveComment, addLiveAnnotations, closeLiveFrame, set: (v) => (liveFrame = v), get: () => liveFrame };'
  )({ frame: frameApi }, () => notes);
}

const pin = (id, extra = {}) => ({
  id,
  kind: 'element',
  url: 'https://main--site--org.aem.page/',
  title: 'Home',
  target: {
    tag: 'h1',
    selector: 'main > h1',
    text: 'Welcome   to the  site',
    rect: { x: 1, y: 2, width: 3, height: 4 },
  },
  comment: 'Say who it is for.',
  createdAt: '2026-12-15T10:00:00.000Z',
  ...extra,
});

test('a page annotation becomes a panel comment anchored by selector and URL', () => {
  const { liveComment } = live([], undefined);
  is(liveComment(pin('a1')), {
    id: 'page:a1',
    text: 'Welcome to the site',
    note: 'Say who it is for.',
    anchor: {
      kind: 'element',
      selector: 'main > h1',
      quote: 'Welcome to the site',
      elementText: 'Welcome   to the  site',
      tag: 'h1',
      url: 'https://main--site--org.aem.page/',
      rect: { x: 1, y: 2, width: 3, height: 4 },
      source: 'page',
    },
  });
  is(liveComment(pin('t1', { kind: 'text', text: 'the site' })).text, 'the site');
  const page = liveComment({ id: 'p1', kind: 'page', url: 'https://x.example/', title: 'X' });
  is([page.text, page.note, page.anchor.selector], ['X', '(no comment)', '']);
  const controls = liveComment(
    pin('c1', {
      comment: undefined,
      controls: [{ label: 'Size', previous: 'M', value: 'L' }, { reference: 'color' }],
    })
  );
  is(controls.note, 'Size: M → L; color:  → ');
  is(liveComment({ id: 'e1', kind: 'page' }).text, '(page)');
});

test('batches add each annotation once and skip malformed entries', () => {
  const notes = [{ id: 'local-1', text: 'kept', note: 'mine' }];
  const { addLiveAnnotations } = live(notes, undefined);
  is(addLiveAnnotations([pin('a1'), pin('a2'), { id: '' }, null, { kind: 'page' }]), 2);
  is(addLiveAnnotations([pin('a1'), pin('a3')]), 1, 'a repeated id is not added again');
  is(addLiveAnnotations('not a list'), 0);
  is(
    notes.map((n) => n.id),
    ['local-1', 'page:a1', 'page:a2', 'page:a3']
  );
});

test('the live path is used only when the sprinkle bridge offers slicc.frame', () => {
  is(live([], undefined).liveFrames(), null);
  is(live([], { open: 1 }).liveFrames(), null);
  const api = { open() {}, close: () => Promise.resolve() };
  is(live([], api).liveFrames(), api);
});

test('closing the live frame stops observing and closes it once', async () => {
  const closed = [];
  const api = {
    open() {},
    close: (id) => {
      closed.push(id);
      return Promise.resolve();
    },
  };
  const env = live([], api);
  let stopped = 0;
  env.set({ id: 'frame-1', observer: { disconnect: () => stopped++ } });
  env.closeLiveFrame();
  env.closeLiveFrame();
  is([closed, stopped, env.get()], [['frame-1'], 1, null]);
});

test('remote previews try the live frame before the snapshot, and leaving the preview closes it', () => {
  const open = extract('async function openPreview(', 'async function preparePreview(');
  const liveAt = open.indexOf('await openLiveFrame(url, epoch)');
  ok(liveAt > 0 && liveAt < open.indexOf('captureSnapshot(url, epoch)'));
  ok(open.indexOf('closeLiveFrame();') < open.indexOf('state.docItem = {...item};'));
  ok(
    open.includes('closeLiveFrame();\n  syncAnnotate();'),
    'the toolbar leaves live mode before the next preview loads'
  );
  ok(extract("getElementById('back-btn')", '// ═══').includes('closeLiveFrame();'));
  ok(
    open.includes('if (!snapshot && await openLiveFrame(url, epoch))'),
    'Snapshot skips the live frame'
  );
  ok(
    template.includes(
      "getElementById('snapshot-btn').addEventListener('click', () => openPreview(state.docItem, false, true))"
    )
  );
});
