import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { is, ok } from 'tst';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const template = fs.readFileSync(path.join(__dirname, '../templates/review.shtml'), 'utf8');
function extract(start, end) {
  const a = template.indexOf(start),
    b = template.indexOf(end, a);
  ok(a >= 0 && b > a, `shipped ${start} is present`);
  return template.slice(a, b);
}

function node(tag, text, attrs = {}) {
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag,
    id: attrs.id || '',
    textContent: text,
    attributes: { ...attrs },
    dispatched: [],
    focused: 0,
    scrolled: 0,
    setAttribute(name, value) {
      el.attributes[name] = String(value);
    },
    removeAttribute(name) {
      delete el.attributes[name];
    },
    getAttribute: (name) => el.attributes[name] ?? null,
    closest: (selector) =>
      selector.startsWith('[')
        ? el.attributes[selector.slice(1, -1)] === undefined
          ? null
          : el
        : el,
    dispatchEvent(event) {
      el.dispatched.push(event);
    },
    focus() {
      el.focused++;
    },
    scrollIntoView() {
      el.scrolled++;
    },
  };
  el.ownerDocument = { querySelectorAll: () => [el] };
  return el;
}

function frame({ selection = null } = {}) {
  const para = node('p', 'The second  line here', { id: 'intro' });
  const html = node('html', '');
  const body = node('body', '');
  const listeners = {};
  const posted = [];
  const theme = { textContent: '' };
  const parent = { postMessage: (m) => posted.push(m) };
  const document = {
    body,
    documentElement: html,
    getElementById: (id) => (id === 'review-theme' ? theme : null),
    querySelector: (selector) => (selector === '#intro' ? para : null),
    querySelectorAll: (selector) =>
      selector.startsWith('[')
        ? [para].filter((n) => n.attributes[selector.slice(1, -1)] !== undefined)
        : [para],
  };
  let send;
  class CustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  new Function(
    'document',
    'addEventListener',
    'getSelection',
    'parent',
    'CustomEvent',
    'CSS',
    `(${extract('function previewAnnotator(', 'function previewScript(')})(...arguments[6])`
  )(
    document,
    (type, fn) => {
      listeners[type] = fn;
    },
    () => selection,
    parent,
    CustomEvent,
    { escape: (s) => s },
    [
      'review-test',
      (channel, fn) => {
        is(channel, 'review-test');
        send = fn;
      },
    ]
  );
  const event = (target, extra = {}) => ({
    target,
    prevented: 0,
    composedPath: () => [target],
    preventDefault() {
      this.prevented++;
    },
    ...extra,
  });
  return { para, html, body, listeners, posted, theme, parent, send: (p) => send(p), event };
}

test('the preview frame starts the editor, marks the page as text, and says it is ready', () => {
  const f = frame();
  is(f.body.attributes['oai-annotation-container-text'], '');
  is(f.para.attributes['data-rv-block'], '');
  is(f.para.tabIndex, 0);
  is(f.posted, [{ channel: 'review-test', type: 'ready' }]);
});

test('a click opens the editor on its block only while annotating, and never navigates', () => {
  const f = frame();
  const idle = f.event(f.para);
  f.listeners.click(idle);
  is([idle.prevented, f.para.dispatched.length], [1, 0], 'reading mode: the link does not follow');
  f.send({ type: 'mode', active: true });
  is(f.html.attributes['data-rv-annotate'], 'true');
  f.listeners.click(f.event(f.para));
  is(
    f.para.dispatched.map((e) => [e.type, JSON.parse(e.detail)]),
    [['review-test:request', { kind: 'element', enter: false }]]
  );
  const ui = f.event(f.para, { composedPath: () => [{ localName: 'mcpcat-annotations' }] });
  f.listeners.click(ui);
  is([ui.prevented, f.para.dispatched.length], [0, 1], 'the editor’s own buttons keep working');
});

test('Enter on a focused block opens the editor and enters annotation mode', () => {
  const f = frame();
  const key = f.event(f.para, { key: 'Enter' });
  f.listeners.keydown(key);
  is(key.prevented, 1);
  is(JSON.parse(f.para.dispatched[0].detail), { kind: 'element', enter: true });
  f.listeners.keydown(f.event(f.body, { key: 'Enter' }));
  is(f.para.dispatched.length, 1, 'the body itself is not a block');
  for (const modifier of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) {
    f.listeners.keydown(f.event(f.para, { key: 'Enter', [modifier]: true }));
  }
  is(f.para.dispatched.length, 1, 'Cmd+Enter after typing elsewhere does not open a comment');
});

test('a saved element comment carries the panel anchor of the block that was picked', () => {
  const f = frame();
  f.send({ type: 'mode', active: true });
  f.listeners.click(f.event(f.para));
  f.send({
    type: 'annotation',
    annotation: { id: 'a1', kind: 'element', target: { selector: 'p' } },
  });
  const sent = f.posted.at(-1);
  is([sent.type, sent.payload.type], ['editor', 'annotation']);
  is(sent.payload.annotation.review, {
    selector: '#intro',
    quote: 'The second line here',
    elementText: 'The second line here',
    tag: 'p',
    prefix: '',
    suffix: '',
    kind: 'element',
    scene: '',
    token: '',
  });
});

test('a saved text comment keeps the selected occurrence', () => {
  const source = 'The second  line here';
  const start = source.indexOf('second');
  const range = {
    startContainer: null,
    startOffset: start,
    commonAncestorContainer: null,
    toString: () => 'second  line',
    cloneRange: () => ({
      selectNodeContents() {},
      setEnd() {},
      toString: () => source.slice(0, start),
    }),
  };
  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    toString: () => 'second  line',
    getRangeAt: () => range,
  };
  const f = frame({ selection });
  range.commonAncestorContainer = f.para;
  f.send({ type: 'mode', active: true });
  f.listeners.mouseup(f.event(f.para));
  const click = f.event(f.para);
  f.listeners.click(click);
  is(f.para.dispatched.length, 0, 'a selection is the editor’s, not a block pick');
  f.send({ type: 'annotation', annotation: { id: 't1', kind: 'text', text: 'second  line' } });
  const anchor = f.posted.at(-1).payload.annotation.review;
  is(
    [anchor.kind, anchor.quote, anchor.prefix, anchor.suffix],
    ['text', 'second line', 'The ', ' here']
  );
});

test('the frame paints, jumps and themes only for its own parent and channel', () => {
  const f = frame();
  const anchor = { selector: '#intro', elementText: 'The second line here' };
  f.listeners.message({ source: {}, data: { channel: 'review-test', type: 'theme', css: 'x' } });
  f.listeners.message({ source: f.parent, data: { channel: 'other', type: 'theme', css: 'x' } });
  is(f.theme.textContent, '');
  f.listeners.message({
    source: f.parent,
    data: { channel: 'review-test', type: 'theme', css: 'body{}' },
  });
  is(f.theme.textContent, 'body{}');
  f.listeners.message({
    source: f.parent,
    data: { channel: 'review-test', type: 'paint', anchors: [anchor] },
  });
  is(f.para.attributes['data-rv-notes'], '');
  f.listeners.message({ source: f.parent, data: { channel: 'review-test', type: 'jump', anchor } });
  is([f.para.scrolled, f.para.focused, f.para.attributes['data-rv-selected']], [1, 1, '']);
  f.listeners.message({
    source: f.parent,
    data: {
      channel: 'review-test',
      type: 'jump',
      anchor: { selector: '#gone', elementText: 'Changed' },
    },
  });
  is(
    f.posted.slice(-2).map((m) => [m.type, m.found]),
    [
      ['jumped', true],
      ['jumped', false],
    ]
  );
});

test('the injected script embeds the editor and cannot close its script tag', () => {
  const previewScript = new Function(
    'previewAnnotator',
    `${extract('function previewScript(', 'let editorSource')}\nreturn previewScript;`
  )(function previewAnnotator(channel, editor) {
    return [channel, editor()];
  });
  const editor = "// GENERATED banner\nfunction annotationEditor() { return '</script><!-- x'; }\n";
  const source = previewScript('review-"x"', editor);
  ok(!/<\/script|<!--/i.test(source));
  ok(!source.includes('GENERATED'), 'the banner line is dropped');
  is(new Function(`return ${source}`)(), ['review-"x"', '</script><!-- x']);
});
