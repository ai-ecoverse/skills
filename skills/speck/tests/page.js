function element(tag, rect) {
  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    value: '',
    outerHTML: `<${tag}>`,
    parentElement: null,
    children: [],
    listeners: {},
    style: {},
    appendChild(child) {
      child.parentElement = node;
      node.children.push(child);
    },
    remove() {
      node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
    },
    contains: (other) => node === other || node.children.some((child) => child.contains(other)),
    addEventListener: (type, fn) => {
      node.listeners[type] = fn;
    },
    removeEventListener: (type) => {
      delete node.listeners[type];
    },
    focus() {},
    getBoundingClientRect: () => rect ?? { top: 0, left: 0, bottom: 10, width: 10, height: 10 },
  };
  return node;
}

export function page() {
  const stored = new Map();
  const sessionStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key),
  };
  const state = { stored };
  state.reload = () => {
    const body = element('body');
    const head = element('head');
    const root = element('html');
    root.appendChild(head);
    root.appendChild(body);
    const heading = element('h1');
    heading.textContent = 'Build faster';
    heading.outerHTML = '<h1>Build faster</h1>';
    body.appendChild(heading);
    const find = (node, id) =>
      node.id === id ? node : node.children.map((c) => find(c, id)).find(Boolean) || null;
    const document = Object.assign(element('document'), {
      body,
      head,
      documentElement: root,
      createElement: (tag) => element(tag),
      getElementById: (id) => find(root, id),
    });
    Object.assign(state, { document, heading, window: { innerHeight: 800, innerWidth: 1200 } });
  };
  state.reload();
  state.eval = (source) =>
    new Function(
      'window',
      'document',
      'sessionStorage',
      'requestAnimationFrame',
      'setTimeout',
      `return ${source}`
    )(
      state.window,
      state.document,
      sessionStorage,
      (fn) => fn(),
      (fn) => fn()
    );
  state.annotate = (instruction) => {
    const { document, heading } = state;
    const event = { target: heading, preventDefault() {}, stopPropagation() {} };
    document.listeners.mouseover?.(event);
    document.listeners.click?.(event);
    const tooltip = document.getElementById('speck-input-tooltip');
    const input = tooltip.children[0];
    input.value = instruction;
    input.listeners.keydown({ key: 'Enter' });
  };
  return state;
}
