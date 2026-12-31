// The shipped configuration is the one BU Bench V2.1 measured: kev-4b-vision
// as System 1, RETRIEVE in budget mode.
import test, { is, ok } from 'tst';
import * as intentMod from '../scripts/intent.js';
import * as kevMod from '../scripts/kev/kev-runtime.js';
import { engine, TAB } from './engine.js';

const lib = intentMod.default || intentMod;
const kev = kevMod.default || kevMod;

const CART = [
  '- Page URL: https://shop.example/cart',
  '- Page Title: Cart',
  '- generic [ref=e9]:',
  '  - heading "Your cart" [level=1] [ref=e1]',
  '  - paragraph [ref=e2]: "Subtotal: $24.99"',
  '  - paragraph [ref=e3]: "Shipping: free"',
  '  - button "Check out" [ref=e4]',
].join('\n');

test('RETRIEVE answers in budget mode by default: the likely texts, in page order', async () => {
  const e = engine({ snapshot: CART, probabilities: { t3: 0.5, t2: 0.3, NONE: 0.2 } });
  const out = await e.handle({ intent: 'what is the subtotal?', tab: TAB, json: true });
  const r = JSON.parse(out.stdout);
  is(r.outcome, 'budget');
  is(r.texts, ['e2 "Subtotal: $24.99"', 'e3 "Shipping: free"']);
  is(e.asked.length, 1);
});

test('only budget retrieval and the measured System 1 are left', () => {
  is(lib.retrieveFlagError(undefined), null);
  is(lib.retrieveFlagError('budget'), null);
  ok(lib.retrieveFlagError('answer'), 'answer mode is gone');
  ok(lib.retrieveFlagError('lexical'), 'lexical mode is gone');
  is(lib.MODELS, ['4b-vision']);
  is(Object.keys(kev.MODELS), ['4b-vision']);
  ok(lib.cleanRequest({ intent: 'click Search', model: 'clef' }).error, 'no remote decider');
  ok(lib.cleanRequest({ intent: 'click Search', model: '0.8b-vision' }).error);
  is(lib.cleanRequest({ intent: 'click Search', model: '4b-vision' }).req.model, '4b-vision');
});
