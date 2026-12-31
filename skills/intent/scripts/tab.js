// playwright-cli on one tab: observe (the snapshot with boxes, the
// viewport, the page scan) and act (click, type, scroll, by ref or by
// place). Every playwright-cli call of a look is recorded with its time.
//
// tabTools({ exec, say, evalJs }) binds the commands to sliccy:exec and a
// logger. evalJs(tab, expression) runs page JavaScript; by default through
// `playwright-cli eval`, which costs ~750 ms a call. A caller may pass
// sliccy:browser's eval instead, ~1 ms (measured 2026-10-02).

const page = require('./snapshot.js');
const pageScan = require('./page-scan.js');
// A long command output, cut for the trace.
const clip = (text, max) => {
  const s = String(text == null ? '' : text);
  return s.length > max ? `${s.slice(0, max)}… (${s.length} chars)` : s;
};

const PAGE_CHANGED = /refused: the page changed while slicc was checking it/;
const NOT_NOW = /refused: (?:target is on|the page changed while|slicc could not finish checking)/;
const UNCHECKED = /refused: slicc could not finish checking/;
const OPENS = new Set(['open', 'tab-new', 'goto', 'navigate']);
const REOPEN_AFTER_MS = [500, 1500];
const READS = new Set(['snapshot', 'screenshot', 'tab-list', 'eval']);
const RETRY_AFTER_MS = [300, 600];
const RETRY_LOOK_AFTER_MS = [300, 600, 1200, 2400, 4800];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function acting(work) {
  const result = await work();
  return PAGE_CHANGED.test(result.stderr || '') ? { ...result, exitCode: 0 } : result;
}

function tabTools({ exec, say = async () => {}, evalJs = null, pause = sleep }) {
  async function reading(work, waits = RETRY_AFTER_MS) {
    let result = await work();
    for (const ms of waits) {
      if (result.exitCode === 0 || !NOT_NOW.test(result.stderr || '')) break;
      await pause(ms);
      result = await work();
    }
    return result;
  }

  async function opening(work) {
    let result = await work();
    const unchecked = () => result.exitCode !== 0 && UNCHECKED.test(result.stderr || '');
    for (const ms of REOPEN_AFTER_MS) {
      if (!unchecked()) return result;
      await pause(ms);
      result = await work();
    }
    if (!unchecked()) return result;
    const tries = REOPEN_AFTER_MS.length + 1;
    const stderr = `${result.stderr.trim()}; tried ${tries} times, so wait a few seconds and open it again\n`;
    return { ...result, stderr };
  }

  const spawnRaw = (argv) => {
    const once = () => exec.spawn(argv);
    return OPENS.has(argv[1]) ? opening(once) : once();
  };

  // Every playwright-cli call of a cycle is recorded for the debug page.
  async function run(argv, rec) {
    const started = Date.now();
    const once = () => exec.spawn(argv);
    const waits = argv[1] === 'snapshot' ? RETRY_LOOK_AFTER_MS : RETRY_AFTER_MS;
    const doing = () => (OPENS.has(argv[1]) ? opening(() => acting(once)) : acting(once));
    const result = await (READS.has(argv[1]) ? reading(once, waits) : doing());
    if (rec) {
      rec.push({
        argv: argv.map((arg) => clip(arg, 300)),
        exitCode: result.exitCode,
        ms: Date.now() - started,
        stdout: clip(result.stdout, 1200),
        stderr: clip(result.stderr, 1200),
      });
    }
    return result;
  }

  async function sh(argv, rec) {
    const result = await run(argv, rec);
    if (result.exitCode !== 0) {
      const detail = (result.stderr || result.stdout || '').trim().slice(0, 500);
      throw new Error(
        `${argv[0]} ${argv[1] || ''} failed (${result.exitCode})${detail ? `: ${detail}` : ''}`
      );
    }
    return result.stdout || '';
  }
  // Page JavaScript: { exitCode, stdout }, like a playwright-cli eval.
  async function js(tab, expression, rec) {
    if (!evalJs) return run(['playwright-cli', 'eval', `--tab=${tab}`, expression], rec);
    const started = Date.now();
    let result;
    try {
      const value = await evalJs(tab, expression);
      result = {
        exitCode: 0,
        stdout: typeof value === 'string' ? value : JSON.stringify(value ?? null),
        stderr: '',
      };
    } catch (err) {
      result = { exitCode: 1, stdout: '', stderr: String((err && err.message) || err) };
    }
    if (rec)
      rec.push({
        argv: ['eval', clip(expression, 300)],
        exitCode: result.exitCode,
        ms: Date.now() - started,
        stdout: clip(result.stdout, 1200),
        stderr: clip(result.stderr, 1200),
      });
    return result;
  }

  const readJs = (tab, expression, rec) => reading(() => js(tab, expression, rec));

  async function jsOk(tab, expression, rec) {
    const result = await js(tab, expression, rec);
    if (result.exitCode !== 0)
      throw new Error(
        `eval failed: ${(result.stderr || result.stdout || '').trim().slice(0, 300)}`
      );
    return result.stdout || '';
  }

  // ── observe ───────────────────────────────────────────────────────────

  const VIEWPORT_JS =
    'JSON.stringify({ width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY), scrollHeight: document.documentElement.scrollHeight })';

  // What the snapshot cannot tell the decider, read in the page each turn:
  // clickable divs and disambiguators for repeated controls (page-scan.js).
  const PAGE_SCAN_JS = `(${pageScan.scan.toString()})()`;

  // A synthetic button (page-scan's clickable div) is clicked in the page:
  // the element under its box centre when that is the control (its text is
  // the label), else the element with exactly that text nearest the box,
  // scrolled into view first. The centre alone missed whenever the page had
  // moved since the scan: Kittens Game's "Refine catnip", 77 times in one
  // hosted run (2026-10-03).
  function clickAt(box, label = '') {
    const x = Math.round(box[0] + box[2] / 2);
    const y = Math.round(box[1] + box[3] / 2);
    return `(() => {
      const want = ${JSON.stringify(String(label).replace(/\s+/g, ' ').trim())};
      const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
      const hit = document.elementFromPoint(${x}, ${y});
      const fits = (el) => el && (!want || norm(el.innerText || el.getAttribute('aria-label')) === want);
      let el = null;
      for (let n = hit; n && n !== document.body; n = n.parentElement) {
        if (fits(n)) { el = n; break; }
      }
      if (!el && hit && !want) el = hit;
      // Live counts change between the scan and the click: numbers aside.
      const series = (t) => t.replace(/\\d[\\d,.]*/g, '#');
      if (!el && want) {
        let best = null;
        for (const c of document.querySelectorAll('body *')) {
          if (series(norm(c.innerText || c.getAttribute('aria-label'))) !== series(want)) continue;
          const r = c.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const d = Math.abs(r.x + r.width / 2 - ${x}) + Math.abs(r.y + r.height / 2 - ${y});
          // The innermost element with the text: a child beats the panel around it.
          if (!best || d < best.d || (d === best.d && best.el.contains(c))) best = { el: c, d };
        }
        el = best && best.el;
        if (el) el.scrollIntoView({ block: 'center' });
      }
      if (!el) return 'missing';
      el.click();
      return 'ok';
    })()`;
  }

  function parseScan(stdout) {
    try {
      const value = JSON.parse(String(stdout).trim());
      const found = typeof value === 'string' ? JSON.parse(value) : value;
      return {
        clickable: Array.isArray(found && found.clickable) ? found.clickable : [],
        disambiguation: Array.isArray(found && found.disambiguation) ? found.disambiguation : [],
      };
    } catch {
      return { clickable: [], disambiguation: [] };
    }
  }

  function parseViewport(stdout) {
    try {
      const value = JSON.parse(String(stdout).trim());
      const viewport = typeof value === 'string' ? JSON.parse(value) : value;
      return viewport && viewport.height > 0 ? viewport : null;
    } catch {
      return null;
    }
  }

  /**
   * One look at the tab. → { shot, disambiguation, raw, viewport, diff, commands, ms }
   * `prev` is the last cycle's observation: the diff against it is the
   * feedback on the last action.
   */
  async function observe(tab, prev, opts) {
    const started = Date.now();
    const commands = [];
    const argv = ['playwright-cli', 'snapshot', `--tab=${tab}`];
    // boxes: false, the look after an action: --boxes costs a CDP call per
    // ref (2.5–3.5× the snapshot, 2026-10-04), and the next call looks again.
    const boxes = opts.viewport && opts.boxes !== false;
    if (boxes) argv.push('--boxes');
    // A snapshot of a huge page can time out once (Wikipedia's Kurt Gödel
    // article: "CDP command timed out", 2026-10-02): try twice more, the
    // last time without boxes, which cost a CDP call per ref.
    let raw;
    for (let attempt = 1; ; attempt++) {
      const plain = attempt === 3 && boxes;
      const result = await run(plain ? argv.filter((a) => a !== '--boxes') : argv, commands);
      if (result.exitCode === 0) {
        raw = result.stdout || '';
        break;
      }
      const detail = (result.stderr || result.stdout || '').trim().slice(0, 300);
      if (attempt >= 3 || !/timed? ?out/i.test(detail)) {
        throw new Error(
          `playwright-cli snapshot failed (${result.exitCode})${detail ? `: ${detail}` : ''}`
        );
      }
      await say(`         snapshot timed out; retrying${attempt === 2 ? ' without boxes' : ''}`);
    }
    const shot = page.parseSnapshot(raw);
    let viewport = null;
    if (opts.viewport) {
      const evaluated = await readJs(tab, VIEWPORT_JS, commands);
      viewport = evaluated.exitCode === 0 ? parseViewport(evaluated.stdout) : null;
    }
    shot.viewport = viewport;
    let shotWithClicks = shot;
    let disambiguation = [];
    if (opts.viewport) {
      const found = await readJs(tab, PAGE_SCAN_JS, commands);
      if (found.exitCode === 0) {
        const scanned = parseScan(found.stdout);
        shotWithClicks = page.promoteClickable(shot, scanned.clickable, viewport);
        disambiguation = scanned.disambiguation;
      }
    }
    return {
      shot: shotWithClicks,
      disambiguation,
      raw,
      viewport,
      diff: page.diffShots(prev && prev.shot, shotWithClicks),
      commands,
      ms: Date.now() - started,
    };
  }

  // ── act ───────────────────────────────────────────────────────────────

  async function openTab(url) {
    const stdout = await sh(['playwright-cli', 'open', url, '--foreground']);
    const match = /targetId:\s*([^\]\s]+)/.exec(stdout);
    if (match) return match[1];
    throw new Error(`playwright-cli open did not report a tab: ${stdout.slice(0, 240)}`);
  }

  // A rich-text editor (contenteditable, The Password Game) has no select():
  // selectAll through execCommand, so typing replaces the text, not appends.
  const SELECT_FOCUSED = `(() => {
    const el = document.activeElement;
    if (el && typeof el.select === 'function') el.select();
    else if (el && el.isContentEditable) document.execCommand('selectAll');
    return 'ok';
  })()`;

  /** Apply one action. Every playwright-cli call lands in `commands`. */
  async function act(tab, action, viewport, commands) {
    if (action.operation === 'SCROLL') {
      // The wheel scrolls whatever is under the mouse, so put the mouse in the
      // middle of the viewport first: at 0,0 it sits on a sticky header.
      const width = viewport ? viewport.width : 1280;
      const height = viewport ? viewport.height : 800;
      const dy = Math.round(height * 0.8) * (action.direction === 'up' ? -1 : 1);
      await sh(
        [
          'playwright-cli',
          'mousemove',
          `--tab=${tab}`,
          String(Math.round(width / 2)),
          String(Math.round(height / 2)),
        ],
        commands
      );
      await sh(['playwright-cli', 'mousewheel', `--tab=${tab}`, '--', '0', String(dy)], commands);
      return;
    }
    if (action.element.synthetic) {
      const clicked = await jsOk(tab, clickAt(action.element.box, action.element.label), commands);
      if (!clicked.includes('ok')) throw new Error(`nothing to click at "${action.element.label}"`);
      return;
    }
    const ref = action.element.token;
    const keystrokes = action.operation === 'TYPE_TEXT';
    // Text goes in as keystrokes. `fill` sets the value, but Google Flights'
    // "Where to?" then opens an empty overlay with no suggestions, and its
    // Return date field drops the value (both seen 2026-09-23). Click the
    // field, select what is there, and type.
    await sh(['playwright-cli', 'click', `--tab=${tab}`, ref], commands);
    if (!keystrokes) return;
    await sh(['sleep', '0.3'], commands);
    await jsOk(tab, SELECT_FOCUSED, commands);
    await sh(['playwright-cli', 'type', `--tab=${tab}`, '--', action.text], commands);
  }

  return { run, spawnRaw, sh, js, readJs, observe, openTab, act };
}

module.exports = { tabTools };
