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

const later = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeElement(tag = 'div') {
  const el = {
    tagName: tag.toUpperCase(),
    localName: tag,
    id: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    href: '',
    children: [],
    attributes: {},
    listeners: {},
    isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(name, value) {
      el.attributes[name] = String(value);
    },
    getAttribute: (name) => el.attributes[name] ?? null,
    addEventListener(type, fn) {
      el.listeners[type] = fn;
    },
    focus() {},
    replaceChildren(...kids) {
      for (const old of el.children) old.isConnected = false;
      el.children = kids;
      for (const kid of kids) kid.isConnected = true;
    },
    getBoundingClientRect: () => ({ left: 10, top: 200, width: 500, height: 600 }),
  };
  return el;
}

function panel({
  frame,
  snapshot = '<html><body><h1>Snapshot</h1></body></html>',
  frames = (fn) => fn(),
} = {}) {
  const elements = {};
  const document = {
    getElementById: (id) => {
      elements[id] ||= fakeElement();
      elements[id].id = id;
      return elements[id];
    },
    createElement: (tag) => fakeElement(tag),
  };
  const calls = { snapshot: 0, saved: 0, panelOpened: 0, observed: [], disconnected: 0 };
  class ResizeObserver {
    constructor(fn) {
      this.fn = fn;
    }
    observe(el) {
      calls.observed.push(el);
    }
    disconnect() {
      calls.disconnected++;
    }
  }
  const state = { items: [], documents: {} };
  const env = new Function(
    'slicc',
    'document',
    'state',
    'ResizeObserver',
    'requestAnimationFrame',
    'addEventListener',
    'captureSnapshot',
    'calls',
    `
    let reviewTabId = null, reviewTabUrl = null, reviewModeActive = false, speckActive = false;
    const hidePopup = () => {}, showView = () => {}, renderAnnotationsList = () => {}, updateSubmitBtn = () => {};
    const saveState = () => { calls.saved++; };
    const toggleAnnotationsPanel = () => { calls.panelOpened++; };
    const previewCommand = async () => ({ exitCode: 1, stderr: 'no fetch in tests' });
    const preparePreview = async (raw) => raw;
    const mdToHtml = (md) => md, bindPreview = () => {}, paintAnnotations = () => {};
    ${extract('let previewEpoch = 0;', 'async function preparePreview(')}
    ${extract('function syncAnnotate()', 'function findAnchor(')}
    return { openPreview, annotations, live: () => liveFrame, snapshotMode: () => snapshotMode };
  `
  )(
    { frame, readFile: async () => Promise.reject(new Error('ENOENT')) },
    document,
    state,
    ResizeObserver,
    frames,
    () => {},
    async () => {
      calls.snapshot++;
      return snapshot;
    },
    calls
  );
  return { ...env, elements, calls, state };
}

function fakeFrames({ refuse = null } = {}) {
  const log = [];
  const listeners = {};
  let count = 0;
  return {
    log,
    emit: (type, detail) => listeners[type]?.(detail),
    open: async (options) => {
      log.push(['open', options]);
      if (refuse) throw new Error(refuse);
      return `frame-${++count}`;
    },
    move: async (id, rect) => log.push(['move', id, rect]),
    close: async (id) => log.push(['close', id]),
    on: (type, fn) => {
      listeners[type] = fn;
      return () => {};
    },
  };
}

const card = {
  id: 'pr-1',
  title: 'PR 1',
  path: '',
  previewUrl: 'https://github.com/org/repo/pull/1',
};

const pin = (id, extra = {}) => ({
  id,
  kind: 'element',
  url: 'https://github.com/org/repo/pull/1',
  title: 'PR 1',
  target: {
    tag: 'h1',
    selector: 'main > h1',
    text: 'Title  here',
    rect: { x: 1, y: 2, width: 3, height: 4 },
  },
  comment: 'Shorten it.',
  ...extra,
});

test('a URL-only card opens the live page at the preview area, not a snapshot', async () => {
  const frames = fakeFrames();
  const p = panel({ frame: frames });
  await p.openPreview(card);
  is(frames.log, [
    ['open', { url: card.previewUrl, rect: { x: 10, y: 200, width: 500, height: 600 } }],
  ]);
  is(p.calls.snapshot, 0, 'no snapshot is captured');
  is(p.live().id, 'frame-1');
  is(p.elements['doc-content'].children[0].id, 'live-stage');
  is(p.calls.observed, [p.live().stage], 'the stage is watched for resizes');
  is(p.elements['annotate-btn'].hidden, true);
  is(p.elements['snapshot-btn'].hidden, false);
  ok(p.elements['preview-help'].textContent.startsWith('Live page.'));
});

test('the live page opens in a hidden tab, where animation frames never run', async () => {
  const frames = fakeFrames();
  const p = panel({ frame: frames, frames: () => {} });
  await p.openPreview(card);
  is([frames.log.length, p.live()?.id], [1, 'frame-1']);
});

test('annotation batches from the live frame become draft comments, once each', async () => {
  const frames = fakeFrames();
  const p = panel({ frame: frames });
  await p.openPreview(card);
  frames.emit('annotations', { frame: 'frame-other', annotations: [pin('x')] });
  is(p.annotations(), [], 'another frame’s batch is ignored');
  frames.emit('annotations', {
    frame: 'frame-1',
    annotations: [pin('a1'), pin('a2', { kind: 'text', text: 'here' }), { id: '' }],
  });
  frames.emit('annotations', { frame: 'frame-1', annotations: [pin('a1')] });
  is(
    p.annotations().map((n) => [n.id, n.text, n.note, n.anchor.selector, n.anchor.source]),
    [
      ['page:a1', 'Title here', 'Shorten it.', 'main > h1', 'page'],
      ['page:a2', 'here', 'Shorten it.', 'main > h1', 'page'],
    ]
  );
  is([p.calls.saved > 0, p.calls.panelOpened], [true, 1], 'an empty repeat batch changes nothing');
});

test('a refused live frame falls back to the snapshot and says why', async () => {
  const frames = fakeFrames({ refuse: 'needs slicc-extension' });
  const p = panel({ frame: frames });
  await p.openPreview(card);
  is(p.calls.snapshot, 1);
  is(p.live(), null);
  is(p.elements['doc-content'].children[0].id, 'asset-frame');
  is(
    p.elements['preview-status'].textContent,
    'Live page unavailable (needs slicc-extension). Showing a snapshot.'
  );
  is(p.elements['snapshot-btn'].hidden, true);
});

test('without slicc.frame the card shows the snapshot as before', async () => {
  const p = panel({ frame: undefined });
  await p.openPreview(card);
  is([p.calls.snapshot, p.live()], [1, null]);
});

test('Snapshot skips the live frame, closes the open one, and is kept for Reload', async () => {
  const frames = fakeFrames();
  const p = panel({ frame: frames });
  await p.openPreview(card);
  await p.openPreview(card, false, true);
  is(frames.log.map((entry) => entry.slice(0, 2)).slice(1), [['close', 'frame-1']]);
  is([p.calls.snapshot, p.live(), p.snapshotMode()], [1, null, true]);
  is([p.elements['annotate-btn'].hidden, p.elements['snapshot-btn'].hidden], [false, true]);
  ok(template.includes('openPreview(state.docItem, true, snapshotMode);'), 'Reload keeps the mode');
});

test('a host-closed frame resets the toolbar and tells the reader to reload', async () => {
  const frames = fakeFrames();
  const p = panel({ frame: frames });
  await p.openPreview(card);
  frames.emit('closed', { frame: 'frame-9' });
  ok(p.live(), 'another frame closing changes nothing');
  frames.emit('closed', { frame: 'frame-1' });
  is(p.live(), null);
  is([p.elements['annotate-btn'].hidden, p.elements['snapshot-btn'].hidden], [false, true]);
  ok(p.elements['doc-content'].innerHTML.includes('The live page closed'));
  is(p.calls.disconnected, 1);
});

test('a frame that opens after the reader moved on is closed at once', async () => {
  const frames = fakeFrames();
  let release;
  const open = frames.open;
  frames.open = (options) =>
    new Promise((resolve) => {
      release = () => resolve(open(options));
    });
  const p = panel({ frame: frames });
  const first = p.openPreview(card);
  await later();
  const second = p.openPreview(
    { ...card, id: 'pr-2', previewUrl: 'https://github.com/org/repo/pull/2' },
    false,
    true
  );
  release();
  await Promise.all([first, second]);
  is(
    frames.log.filter((entry) => entry[0] === 'close'),
    [['close', 'frame-1']]
  );
  is(p.live(), null);
});

test('a page annotation without comment or target still makes a readable comment', () => {
  const { liveComment } = new Function(
    `${extract('function liveComment(', 'function addLiveAnnotations(')}\nreturn { liveComment };`
  )();
  const page = liveComment({ id: 'p1', kind: 'page', url: 'https://x.example/', title: 'X' });
  is([page.text, page.note, page.anchor.selector], ['X', '(no comment)', '']);
  is(liveComment({ id: 'e1', kind: 'page' }).text, '(page)');
  is(
    liveComment(
      pin('c1', {
        comment: undefined,
        controls: [{ label: 'Size', previous: 'M', value: 'L' }, { reference: 'color' }],
      })
    ).note,
    'Size: M → L; color:  → '
  );
});
