import fs from 'node:fs';
import path from 'node:path';
import test, { is } from 'tst';
import { SKILL } from './run.js';

const html = fs.readFileSync(path.join(SKILL, 'templates/slicc-demo.shtml'), 'utf8');
const [, script] = /<script>([\s\S]*)<\/script>/.exec(html);

function element(topic) {
  const classes = new Set();
  const listeners = {};
  return {
    dataset: { topic, icon: 'zap' },
    style: { setProperty() {}, getPropertyValue: () => '#fbbf24' },
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    fire: (type, event) => listeners[type](event),
    setAttribute() {},
    replaceChildren() {},
    focus() {},
    getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }),
  };
}

function load(files) {
  const elements = new Map();
  const licks = [];
  const timers = [];
  const cards = [element('Licks')];
  const get = (id) => elements.get(id) ?? elements.set(id, element()).get(id);
  const scope = {
    document: {
      getElementById: get,
      createElement: () => element(),
      querySelectorAll: () => cards,
      addEventListener() {},
      activeElement: null,
    },
    window: { innerWidth: 320, innerHeight: 600, addEventListener() {} },
    requestAnimationFrame() {},
    LucideIcons: { render() {} },
    slicc: {
      lick: (event) => licks.push(event),
      readFile: async (file) => {
        if (!(file in files)) throw new Error(`no file ${file}`);
        return files[file];
      },
    },
    setTimeout: (run) => timers.push(run),
  };
  new Function(...Object.keys(scope), script)(...Object.values(scope));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return {
    get,
    licks,
    cards,
    async tick() {
      await settle();
      for (const run of timers.splice(0)) run();
      await settle();
    },
  };
}

const FILE = '/shared/sprinkles/slicc-demo/detail.json';
const detail = (id, text) => JSON.stringify({ id, topic: 'Licks', detail: text, tags: ['<x>'] });

test('the panel shows each new text once, and markup in it stays text', async () => {
  const files = { [FILE]: detail('1', 'from an earlier tour') };
  const panel = load(files);
  await panel.tick();
  is(panel.get('drawer-content').innerHTML, undefined);
  files[FILE] = detail('2', '**A** `lick` <img src=x>\n\nnext');
  await panel.tick();
  is(
    panel.get('drawer-content').innerHTML,
    '<p><strong>A</strong> <code>lick</code> &lt;img src=x&gt;</p><p>next</p>' +
      '<div class="detail-tag-row"><span class="detail-tag">&lt;x&gt;</span></div>'
  );
  is(panel.get('detail-overlay').classList.contains('open'), true);
  panel.get('detail-close').fire('click');
  await panel.tick();
  is(panel.get('detail-overlay').classList.contains('open'), false);
});

test('a button sends its action and topic as a lick and opens the drawer', async () => {
  const panel = load({});
  const button = { dataset: { action: 'show-me' }, closest: () => panel.cards[0] };
  panel.get('concept-grid').fire('click', { target: { closest: () => button } });
  is(panel.licks, [{ action: 'show-me', data: { topic: 'Licks' } }]);
  is(panel.get('drawer-title').textContent, 'Licks');
  is(panel.get('drawer-loading').style.display, 'flex');
  panel.get('concept-grid').fire('click', { target: { closest: () => null } });
  is(panel.licks.length, 1);
});
