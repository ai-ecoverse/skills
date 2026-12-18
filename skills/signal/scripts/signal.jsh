#!/usr/bin/env jsh
const { exec } = require('sliccy:exec');
const browser = require('sliccy:browser');
const cli = require('sliccy:cli');
const fmt = require('sliccy:fmt');
const fs = require('fs');

// ─── Arg parsing ─────────────────────────────────────────────────────────────

const { positional: _pos, flags } = process.argv.parseFlags();
const subcommand = (_pos[0] || '').toLowerCase();
const positional = _pos.slice(1);

if (!subcommand || subcommand === 'help' || flags.help || flags.h) {
  cli.help(usageText());
}

function sleep(ms) {
  return Promise.resolve();
}

// Strip Signal bidi isolates (U+2068 FIRST-STRONG ISOLATE / U+2069 POP) and
// collapse whitespace.
function cleanText(s) {
  if (s == null) return '';
  return String(s)
    .replace(/[\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ─── Tab discovery ───────────────────────────────────────────────────────────

const SIGNAL_TAB = /background\.html|Signal\.app/i;
const SETUP_HINT =
  'Start Signal Desktop with remote debugging (slicc launch --browser <its id from slicc browsers> --kill)\n' +
  'and set SLICC_CDP_URL to the DevTools URL it prints, then retry: signal tabs';

let _tab = null;

async function findSignalTab({ fatal = true } = {}) {
  if (_tab) return _tab;
  let found = null;
  try {
    found = await browser.findTab({ urlMatch: SIGNAL_TAB });
  } catch (e) {
    if (!fatal) return null;
    cli.die('could not reach a browser over CDP: ' + String((e && e.message) || e).trim() + '\n' + SETUP_HINT, {
      prefix: 'signal',
    });
  }
  if (!found) {
    if (!fatal) return null;
    cli.die('No Signal Desktop tab found.\n' + SETUP_HINT, { prefix: 'signal' });
  }
  _tab = found;
  return _tab;
}

async function withRetry(fn, { attempts = 5, delayMs = 1500, label = 'op' } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      const msg = String(e && e.message ? e.message : e);
      const retryable = /timed out|Runtime\.enable|Target closed|WebSocket/i.test(msg);
      if (!retryable || i === attempts - 1) throw e;
      await sleep(delayMs * (i + 1));
    }
  }
  throw lastErr;
}

async function pwEval(expression) {
  const tab = await findSignalTab();
  const expr = String(expression).trim();
  return withRetry(() => browser.evalAsync(tab, expr), { label: 'eval' });
}

async function pwEvalJson(expression) {
  const raw = await pwEval(expression);
  let data = raw;
  // Unwrap up to two layers of JSON encoding
  for (let i = 0; i < 2; i++) {
    if (typeof data !== 'string') break;
    const t = data.trim();
    if (!t || (t[0] !== '{' && t[0] !== '[' && t[0] !== '"' && t !== 'true' && t !== 'false' && t !== 'null' && !/^-?\d/.test(t))) {
      break;
    }
    try {
      data = JSON.parse(t);
    } catch (e) {
      break;
    }
  }
  if (typeof data === 'string' || data == null) {
    // Last resort: expression forgot to JSON.stringify
    throw new Error('Failed to parse eval JSON: ' + String(raw).slice(0, 300));
  }
  return data;
}

// ─── In-page scrapers (injected as source strings) ───────────────────────────

const SRC_LIST_CHATS = `
(() => {
  function clean(s) {
    return String(s || '').replace(/[\\u2066-\\u2069]/g, '').replace(/\\s+/g, ' ').trim();
  }
  const buttons = [...document.querySelectorAll(
    'button.module-conversation-list__item--contact-or-conversation'
  )];
  const chats = buttons.map((b) => {
    const nameEl = b.querySelector(
      '.module-conversation-list__item--contact-or-conversation__content__header__name__contact-name, .module-contact-name'
    );
    const dateEl = b.querySelector(
      '.module-conversation-list__item--contact-or-conversation__content__header__date'
    );
    const msgEl = b.querySelector(
      '.module-conversation-list__item--contact-or-conversation__content__message__text'
    );
    const aria = b.getAttribute('aria-label') || '';
    let unread = 0;
    const m = aria.match(/(\\d+)\\s+new messages/);
    if (m) unread = parseInt(m[1], 10);
    const selected =
      b.className.includes('selected') ||
      b.getAttribute('aria-selected') === 'true' ||
      b.hasAttribute('data-selected');
    return {
      id: b.getAttribute('data-id') || null,
      serviceId: b.getAttribute('data-testid') || null,
      name: clean(nameEl ? nameEl.textContent : ''),
      time: clean(dateEl ? dateEl.textContent : ''),
      preview: clean(msgEl ? msgEl.textContent : '').slice(0, 160),
      unread,
      selected: !!selected,
    };
  });
  // Unread badge on Chats tab
  let totalUnread = null;
  const badge = document.querySelector(
    '[data-testid="NavTabsItem--Chats"] .NavTabs__ItemIconLabel, .NavTabs__Item--Chats .NavTabs__ItemIconLabel'
  );
  if (badge) {
    const n = parseInt(clean(badge.textContent).replace(/\\D+/g, ''), 10);
    if (!isNaN(n)) totalUnread = n;
  }
  return JSON.stringify({
    ok: true,
    count: chats.length,
    totalUnread,
    title: document.title,
    chats,
  });
})()
`;

const SRC_OPEN_CHAT = (query) => `
(() => {
  function clean(s) {
    return String(s || '').replace(/[\\u2066-\\u2069]/g, '').replace(/\\s+/g, ' ').trim();
  }
  const q = ${JSON.stringify(query)};
  const qLower = q.toLowerCase();
  const buttons = [...document.querySelectorAll(
    'button.module-conversation-list__item--contact-or-conversation'
  )];
  function meta(b) {
    const nameEl = b.querySelector(
      '.module-conversation-list__item--contact-or-conversation__content__header__name__contact-name, .module-contact-name'
    );
    return {
      id: b.getAttribute('data-id') || '',
      serviceId: b.getAttribute('data-testid') || '',
      name: clean(nameEl ? nameEl.textContent : ''),
      aria: clean(b.getAttribute('aria-label') || ''),
    };
  }
  let btn = null;
  // Exact id / serviceId
  btn = buttons.find((b) => {
    const m = meta(b);
    return m.id === q || m.serviceId === q;
  });
  // Exact name (case-insensitive). Distinct conversations can share a display
  // name, so report that as ambiguous instead of silently taking the first row.
  if (!btn) {
    const exact = buttons.filter((b) => meta(b).name.toLowerCase() === qLower);
    if (exact.length === 1) btn = exact[0];
    else if (exact.length > 1) {
      return JSON.stringify({
        ok: false,
        error: 'ambiguous',
        matches: exact.slice(0, 8).map((b) => meta(b)),
      });
    }
  }
  // Substring name
  if (!btn) {
    const hits = buttons.filter((b) => meta(b).name.toLowerCase().includes(qLower));
    if (hits.length === 1) btn = hits[0];
    else if (hits.length > 1) {
      return JSON.stringify({
        ok: false,
        error: 'ambiguous',
        matches: hits.slice(0, 8).map((b) => meta(b)),
      });
    }
  }
  if (!btn) {
    return JSON.stringify({
      ok: false,
      error: 'not_found',
      query: q,
      available: buttons.slice(0, 30).map((b) => meta(b).name),
    });
  }
  btn.focus();
  btn.click();
  return JSON.stringify({ ok: true, opened: meta(btn) });
})()
`;

// Report which conversation is actually rendered, keyed on a STABLE identity.
// The header title is not an identity: two conversations can share a display
// name, so a still-mounted previous chat can satisfy a title-only check. The
// left pane marks the selected row and that row carries the conversation's
// stable ids (data-id / data-testid), which is the identity to compare.
const SRC_CONFIRM_OPEN = (wantTitle) => `
(() => {
  function clean(s) {
    return String(s || '').replace(/[\\u2066-\\u2069]/g, '').replace(/\\s+/g, ' ').trim();
  }
  const want = ${JSON.stringify(String(wantTitle || ''))};
  const rows = [...document.querySelectorAll(
    'button.module-conversation-list__item--contact-or-conversation'
  )];
  function nameOf(b) {
    const nameEl = b.querySelector(
      '.module-conversation-list__item--contact-or-conversation__content__header__name__contact-name, .module-contact-name'
    );
    return clean(nameEl ? nameEl.textContent : '');
  }
  const selected = rows.filter((b) =>
    b.className.includes('selected') ||
    b.getAttribute('aria-selected') === 'true' ||
    b.hasAttribute('data-selected')
  );
  const only = selected.length === 1 ? selected[0] : null;
  const header = document.querySelector('.module-ConversationHeader__header__info__title');
  return JSON.stringify({
    hasView: !!document.querySelector('.ConversationView, .module-timeline'),
    title: header ? clean(header.textContent) : null,
    selectedId: only ? (only.getAttribute('data-id') || '') : '',
    selectedServiceId: only ? (only.getAttribute('data-testid') || '') : '',
    titleMatches: want ? rows.filter((b) => nameOf(b) === want).length : 0,
  });
})()
`;

const SRC_READ_MESSAGES = (limit) => `
(() => {
  function clean(s) {
    return String(s || '').replace(/[\\u2066-\\u2069]/g, '').replace(/\\s+/g, ' ').trim();
  }
  const limit = ${Number(limit) || 30};
  const header = document.querySelector('.module-ConversationHeader__header__info__title');
  const title = header ? clean(header.textContent) : null;
  if (!document.querySelector('.ConversationView, .module-timeline')) {
    return JSON.stringify({ ok: false, error: 'no_open_chat', title });
  }
  const nodes = [...document.querySelectorAll('.module-message')];
  const msgs = nodes.map((m) => {
    const incoming = m.classList.contains('module-message--incoming');
    const outgoing = m.classList.contains('module-message--outgoing');
    const authorEl = m.querySelector('.module-message__author');
    const textEl = m.querySelector('.module-message__text');
    const dateEl = m.querySelector('.module-message__metadata__date');
    let time = null;
    if (dateEl) {
      time =
        dateEl.getAttribute('datetime') ||
        dateEl.getAttribute('title') ||
        clean(dateEl.textContent) ||
        null;
    }
    const wrap = m.closest('.module-message__wrapper') || m;
    const labelled = wrap.getAttribute('aria-labelledby') || '';
    // Prefer accessible full text when bubble text is empty (stickers, deletes)
    let text = textEl ? clean(textEl.textContent) : '';
    if (!text && labelled) {
      const acc = document.getElementById(labelled);
      if (acc) text = clean(acc.textContent).slice(0, 400);
    }
    const hasAttach = !!m.querySelector(
      '.module-message__attachment-container, [class*="attachment"], img.module-image__image'
    );
    return {
      direction: outgoing ? 'out' : incoming ? 'in' : '?',
      author: authorEl ? clean(authorEl.textContent) : outgoing ? 'You' : null,
      text: text || null,
      time,
      attachment: hasAttach,
      id: m.getAttribute('data-testid') || null,
    };
  });
  // Return the last N
  const sliced = msgs.slice(-limit);
  return JSON.stringify({
    ok: true,
    title,
    count: sliced.length,
    totalRendered: msgs.length,
    messages: sliced,
  });
})()
`;

const SRC_ENSURE_CHATS_TAB = `
(() => {
  const chatsTab = document.querySelector('[data-testid="NavTabsItem--Chats"]');
  if (chatsTab && chatsTab.getAttribute('aria-selected') !== 'true') {
    chatsTab.click();
    return JSON.stringify({ ok: true, switched: true });
  }
  return JSON.stringify({ ok: true, switched: false });
})()
`;

const SRC_COMPOSER_STATE = `
(() => {
  const editor = document.querySelector('.ql-editor');
  const header = document.querySelector('.module-ConversationHeader__header__info__title');
  function clean(s) {
    return String(s || '').replace(/[\\u2066-\\u2069]/g, '').replace(/\\s+/g, ' ').trim();
  }
  return JSON.stringify({
    ok: !!editor,
    title: header ? clean(header.textContent) : null,
    content: editor ? clean(editor.textContent) : null,
    isBlank: editor ? editor.classList.contains('ql-blank') : null,
  });
})()
`;

const SRC_FOCUS_COMPOSER = `
(() => {
  const editor = document.querySelector('.ql-editor');
  if (!editor) return JSON.stringify({ ok: false, error: 'no_composer' });
  editor.focus();
  // Place caret at end
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return JSON.stringify({ ok: true });
})()
`;

const SRC_CLEAR_COMPOSER = `
(() => {
  const editor = document.querySelector('.ql-editor');
  if (!editor) return JSON.stringify({ ok: false, error: 'no_composer' });
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  try { document.execCommand('delete'); } catch (e) {}
  editor.innerHTML = '<div dir="auto"><br></div>';
  editor.classList.add('ql-blank');
  try {
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  } catch (e) {}
  return JSON.stringify({ ok: true, content: editor.textContent });
})()
`;

const SRC_INSERT_TEXT = (text) => `
(() => {
  const editor = document.querySelector('.ql-editor');
  if (!editor) return JSON.stringify({ ok: false, error: 'no_composer' });
  editor.focus();
  const sel = window.getSelection();
  const r = document.createRange();
  r.selectNodeContents(editor);
  sel.removeAllRanges();
  sel.addRange(r);
  try { document.execCommand('delete'); } catch (e) {}
  const text = ${JSON.stringify(String(text))};
  document.execCommand('insertText', false, text);
  try {
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  } catch (e) {}
  return JSON.stringify({ ok: true, content: editor.textContent });
})()
`;

const SRC_PRESS_ENTER = `
(() => {
  const editor = document.querySelector('.ql-editor');
  if (!editor) return JSON.stringify({ ok: false, error: 'no_composer' });
  editor.focus();
  function fire(type) {
    const ev = new KeyboardEvent(type, {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
      bubbles: true, cancelable: true,
    });
    return editor.dispatchEvent(ev);
  }
  const kd = fire('keydown');
  fire('keypress');
  fire('keyup');
  return JSON.stringify({ ok: true, keydownNotCancelled: kd });
})()
`;

// ─── Higher-level ops ────────────────────────────────────────────────────────

async function ensureChatsTab() {
  await pwEvalJson(SRC_ENSURE_CHATS_TAB);
  await sleep(200);
}

async function listChats() {
  await ensureChatsTab();
  return pwEvalJson(SRC_LIST_CHATS);
}

async function openChat(query) {
  await ensureChatsTab();
  const res = await pwEvalJson(SRC_OPEN_CHAT(query));
  if (!res.ok) return res;
  // Wait until the conversation we clicked is the one actually RENDERED — not
  // merely that a ConversationView is mounted, and not merely that the header
  // title matches. When switching from another chat the previous view stays
  // mounted while the new one loads (and sleep() is a no-op here), and two
  // conversations can share a display title, so a title-only check can confirm
  // the wrong chat. Confirm on the stable conversation id of the selected
  // left-pane row wherever Signal exposes it, and fall back to the title only
  // when that title is unique among visible rows. Each poll is a real eval
  // round-trip, which provides the wait.
  const wantId = String((res.opened && res.opened.id) || '');
  const wantServiceId = String((res.opened && res.opened.serviceId) || '');
  const wantTitle = cleanText(res.opened && res.opened.name);
  res.confirmed = false;
  for (let i = 0; i < 20; i++) {
    const state = await pwEvalJson(SRC_CONFIRM_OPEN(wantTitle));
    if (!state || !state.hasView) continue;
    if (wantTitle && cleanText(state.title) !== wantTitle) continue;
    const haveId = String(state.selectedId || '');
    const haveServiceId = String(state.selectedServiceId || '');
    if ((wantId && haveId) || (wantServiceId && haveServiceId)) {
      // Stable identity is readable — it must be the row we clicked.
      if ((wantId && haveId === wantId) || (wantServiceId && haveServiceId === wantServiceId)) {
        res.confirmed = true;
        break;
      }
      res.confirmDetail = 'another conversation is still selected in the chat list';
      continue;
    }
    if ((state.titleMatches || 0) > 1) {
      // Duplicate display titles and no readable selected-row id: refuse to
      // guess which of them is open.
      res.confirmDetail =
        state.titleMatches + ' visible conversations share the title "' + wantTitle +
        '" and no selected-row id is exposed to tell them apart';
      continue;
    }
    res.confirmed = true;
    break;
  }
  return res;
}

async function readMessages(limit) {
  return pwEvalJson(SRC_READ_MESSAGES(limit));
}

function matchChats(chats, query) {
  const q = cleanText(query).toLowerCase();
  if (!q) return chats;
  return chats.filter((c) => {
    const hay = [c.name, c.preview, c.id, c.serviceId].map((x) => cleanText(x).toLowerCase()).join(' ');
    return hay.includes(q);
  });
}

async function resolveOpenTarget(nameOrId) {
  if (!nameOrId) {
    // Use currently open chat
    const state = await pwEvalJson(SRC_COMPOSER_STATE);
    if (state && state.title) return { ok: true, opened: { name: state.title } };
    return { ok: false, error: 'no_open_chat' };
  }
  return openChat(nameOrId);
}

// ─── Output helpers ──────────────────────────────────────────────────────────

function printChatsTable(chats) {
  if (!chats.length) {
    console.log('(no chats visible in the left pane)');
    return;
  }
  const rows = [
    ['UNREAD', 'TIME', 'NAME', 'PREVIEW'],
    ...chats.map((c) => [
      c.unread ? String(c.unread) : '',
      c.time || '',
      c.name || '',
      (c.preview || '').slice(0, 60),
    ]),
  ];
  console.log(fmt.table(rows, [6, 12, 24, 60]));
}

function printMessages(data) {
  console.log('Chat: ' + (data.title || '(unknown)'));
  console.log('Showing ' + data.count + ' of ' + data.totalRendered + ' rendered messages');
  console.log('---');
  for (const m of data.messages || []) {
    const who = m.direction === 'out' ? 'You' : m.author || 'Them';
    const when = m.time ? '  ' + m.time : '';
    const attach = m.attachment ? ' [attachment]' : '';
    const body = m.text || (m.attachment ? '(attachment)' : '(empty)');
    console.log('[' + (m.direction || '?') + '] ' + who + when + attach);
    console.log('  ' + body);
  }
}

function usageText() {
  return `signal — Signal Desktop CLI (CDP / DOM automation)

Requires Signal Desktop running with remote debugging, and SLICC_CDP_URL set
to its DevTools URL (slicc launch --browser <its id from slicc browsers> --kill).
Find the tab:  signal tabs

Commands:
  signal tabs | status              Find the live Signal CDP tab
  signal chats | list [--json] [--unread]
                                    List conversations in the left pane
  signal search <query> [--json]    Filter chats by name/preview
  signal open <name|id>             Open a conversation
  signal read [name|id] [--limit=N] [--json]
                                    Read recent messages (opens chat if named)
  signal send <name|id> <text> --yes
                                    Send a message (REFUSES without --yes)
  signal send <name|id> <text> --draft
                                    Fill the composer only; do not press Send/Enter
  signal watch <name|id> [--every=<minutes>] [--force] [--json]
                                    Wake the cone when (and only when) a chat changes
  signal watches [--json]           List active watches
  signal unwatch <watch-id|all>     Stop watching
  signal watch-poll [--json]        Run one poll pass (run by the crontab job)
  signal reinject                   Re-install the crontab job and webhook for stored watches
  signal help                       This help

Safety:
  - Default is read-only.
  - \`send\` requires --yes. Prefer --draft to validate composer fill.
  - Do not exfiltrate full message history into notifications; summarize.
  - Do not change Signal account settings.

Watching (SLICC 7):
  Signal has no push and no readable socket (E2E), so change detection polls.
  \`signal watch\` installs one crontab job, "signal-watch-poll", at the SMALLEST
  --every of all watches; it runs \`signal watch-poll\`, which reads the left-pane
  chat LIST once (no chat switching), skips any watch not yet due for its own
  --every, and only when a watched row changed runs
  \`agent send cone --lick=webhook --source signal-watch\` with the event. The
  webhook is ~/.slicc/webhooks/signal-watch.json, which \`signal watch\` creates.
  A row missing from the virtualized pane is skipped, not reported. The
  fingerprint (unread + last-message preview) stays in the local state directory
  ($XDG_STATE_HOME/signal, else ~/.local/state/signal); the lick carries metadata
  only, plus the conversation id. The job's output is in
  /var/log/cron/<user>/signal-watch-poll.log.

Notes:
  - Only chats currently rendered in the virtualized left pane are listed
    (typically the most recent ~15-30). Scroll the pane in the UI for older ones,
    or use search once a UI search path is driven.
  - CDP can time out; the CLI retries Runtime.enable failures.
`;
}

// ─── Subcommands ─────────────────────────────────────────────────────────────

async function cmdTabs() {
  const tab = await findSignalTab({ fatal: false });
  const tabs = tab ? [{ id: tab.targetId, url: tab.url || '', title: tab.title || '' }] : [];
  if (flags.json) {
    cli.out({ ok: true, count: tabs.length, tabs });
    return;
  }
  if (!tabs.length) {
    console.log('No Signal Desktop tabs found.');
    console.log(SETUP_HINT);
    process.exit(1);
  }
  for (const t of tabs) {
    console.log(t.id);
    console.log('  url:    ' + t.url);
    console.log('  title:  ' + t.title);
  }
  try {
    const title = await withRetry(() => browser.evalAsync(tab, 'document.title'), { attempts: 3 });
    console.log('  live:   yes (' + title + ')');
  } catch (e) {
    console.log('  live:   no (' + String(e.message || e).slice(0, 120) + ')');
  }
}

async function cmdChats() {
  const data = await listChats();
  if (!data.ok) cli.die(data.error || 'list failed', { prefix: 'signal' });
  let chats = data.chats || [];
  if (flags.unread) chats = chats.filter((c) => c.unread > 0);
  if (flags.json) {
    cli.out({ ok: true, count: chats.length, totalUnread: data.totalUnread, title: data.title, chats });
    return;
  }
  if (data.totalUnread != null) {
    console.log('Title: ' + data.title + '  |  tab unread badge: ' + data.totalUnread);
  } else {
    console.log('Title: ' + data.title);
  }
  printChatsTable(chats);
}

async function cmdSearch() {
  const q = positional.join(' ').trim();
  if (!q) cli.die('usage: signal search <query>', { prefix: 'signal' });
  const data = await listChats();
  const hits = matchChats(data.chats || [], q);
  if (flags.json) {
    cli.out({ ok: true, query: q, count: hits.length, chats: hits });
    return;
  }
  console.log('Search: ' + q + '  (' + hits.length + ' hits)');
  printChatsTable(hits);
}

async function cmdOpen() {
  const q = positional.join(' ').trim();
  if (!q) cli.die('usage: signal open <name|id>', { prefix: 'signal' });
  const res = await openChat(q);
  if (!res.ok) {
    if (res.error === 'ambiguous') {
      console.error('Ambiguous match for "' + q + '":');
      for (const m of res.matches || []) console.error('  - ' + m.name + '  (' + m.id + ')');
      process.exit(1);
    }
    if (res.error === 'not_found') {
      console.error('No chat matching "' + q + '".');
      if (res.available && res.available.length) {
        console.error('Visible chats: ' + res.available.join(', '));
      }
      process.exit(1);
    }
    cli.die(res.error || 'open failed', { prefix: 'signal' });
  }
  if (flags.json) cli.out(res);
  else console.log('Opened: ' + (res.opened && res.opened.name) + '  id=' + (res.opened && res.opened.id));
}

async function cmdRead() {
  const limit = flags.limit ? parseInt(flags.limit, 10) : 20;
  const q = positional.join(' ').trim();
  if (q) {
    const res = await openChat(q);
    if (!res.ok) {
      if (res.error === 'ambiguous') {
        console.error('Ambiguous match — pass one of these ids instead:');
        for (const m of res.matches || []) console.error('  - ' + m.name + '  (' + m.id + ')');
        process.exit(1);
      }
      cli.die(res.error === 'not_found' ? 'Chat not found: ' + q : res.error || 'open failed', {
        prefix: 'signal',
      });
    }
    if (res.confirmed === false) {
      cli.die(
        'could not confirm "' + q + '" is the open conversation — aborting so this ' +
          'does not return messages from another chat' +
          (res.confirmDetail ? ' (' + res.confirmDetail + ')' : '') +
          '. Retry, or: signal open ' + JSON.stringify(q),
        { prefix: 'signal' }
      );
    }
    await sleep(400);
  }
  const data = await readMessages(limit);
  if (!data.ok) {
    cli.die(
      data.error === 'no_open_chat'
        ? 'No chat open. Pass a name: signal read "Weekend Hikers"'
        : data.error || 'read failed',
      { prefix: 'signal' }
    );
  }
  if (flags.json) cli.out(data);
  else printMessages(data);
}

async function cmdSend() {
  // signal send <name|id> <text...> --yes|--draft
  if (positional.length < 2) {
    cli.die('usage: signal send <name|id> <text> --yes   (or --draft)', { prefix: 'signal' });
  }
  const target = positional[0];
  const text = positional.slice(1).join(' ');
  if (!text) cli.die('message text is empty', { prefix: 'signal' });

  const draftOnly = !!(flags.draft || flags['dry-run'] || flags.dryrun);
  const yes = !!(flags.yes || flags.y);

  if (!draftOnly && !yes) {
    cli.die(
      'refusing to send without --yes\n' +
        '  Draft only:  signal send ' +
        JSON.stringify(target) +
        ' ' +
        JSON.stringify(text) +
        ' --draft\n' +
        '  Really send: signal send ' +
        JSON.stringify(target) +
        ' ' +
        JSON.stringify(text) +
        ' --yes',
      { prefix: 'signal' }
    );
  }

  const opened = await openChat(target);
  if (!opened.ok) {
    cli.die(
      opened.error === 'not_found'
        ? 'Chat not found: ' + target
        : opened.error === 'ambiguous'
          ? 'Ambiguous chat name — pass the conversation id (signal chats --json)'
          : opened.error || 'open failed',
      { prefix: 'signal' }
    );
  }
  if (opened.confirmed === false) {
    cli.die(
      'could not confirm "' + target + '" is the open conversation — aborting to avoid ' +
        'sending to the wrong chat' +
        (opened.confirmDetail ? ' (' + opened.confirmDetail + ')' : '') +
        '. Retry, or open it first with: signal open ' + JSON.stringify(target),
      { prefix: 'signal' }
    );
  }
  await sleep(400);

  // Focus composer and clear any leftover draft
  const focus = await pwEvalJson(SRC_FOCUS_COMPOSER);
  if (!focus.ok) cli.die('No composer found — is a chat open?', { prefix: 'signal' });
  await pwEvalJson(SRC_CLEAR_COMPOSER);
  await sleep(150);
  await pwEvalJson(SRC_FOCUS_COMPOSER);

  const ins = await pwEvalJson(SRC_INSERT_TEXT(text));
  if (!ins.ok) cli.die('Composer insert failed', { prefix: 'signal' });

  const state = await pwEvalJson(SRC_COMPOSER_STATE);
  const typed = cleanText(state && state.content);
  if (!typed) {
    cli.die('Composer did not accept text (CDP type failed). Retry.', { prefix: 'signal' });
  }

  if (draftOnly) {
    const out = {
      ok: true,
      draft: true,
      sent: false,
      to: opened.opened,
      text: typed,
      note: 'Composer filled only. Nothing was sent. Clear manually or send with --yes.',
    };
    if (flags.json) cli.out(out);
    else {
      console.log('DRAFT only (not sent)');
      console.log('To:   ' + (opened.opened && opened.opened.name));
      console.log('Text: ' + typed);
    }
    return;
  }

  // Send = Enter in the composition box (Signal has no separate Send button
  // when the mic/send toggle is voice-mode; Enter is the reliable path).
  await pwEvalJson(SRC_FOCUS_COMPOSER);
  await pwEvalJson(SRC_PRESS_ENTER);

  const after = await pwEvalJson(SRC_COMPOSER_STATE);
  const stillThere = cleanText(after && after.content);
  const sent = !stillThere || stillThere !== typed;

  const result = {
    ok: sent,
    draft: false,
    sent,
    to: opened.opened,
    text: typed,
    composerAfter: stillThere || '',
  };
  if (flags.json) cli.out(result);
  else if (sent) {
    console.log('Sent to ' + (opened.opened && opened.opened.name) + ': ' + typed);
  } else {
    console.error('Send may have failed — composer still holds: ' + stillThere);
    process.exit(1);
  }
}

const WATCH_CRON_NAME = 'signal-watch-poll';
const WATCH_SOURCE = 'signal-watch';
const WATCH_EVENT = 'signal.activity';
const WATCH_FILE = /^watch-([a-z0-9][a-z0-9-]*)\.json$/;
const WATCH_ID = /^[a-z0-9][a-z0-9-]*$/;
const CRON_NAME_LINE = /^#\s*name:\s*(.*?)\s*$/;

function homeDir() {
  return process.env.HOME || require('os').homedir();
}

function stateDir() {
  if (process.env.XDG_STATE_HOME) return process.env.XDG_STATE_HOME + '/signal';
  return homeDir() + '/.local/state/signal';
}

function webhookPath() {
  return homeDir() + '/.slicc/webhooks/' + WATCH_SOURCE + '.json';
}

function webhookConfig() {
  return {
    target: 'cone',
    message: 'A watched Signal chat has new activity. The body names the chat and holds a hint (signal read <id>) to read it.',
  };
}

function watchStatePath(id) {
  return stateDir() + '/watch-' + id + '.json';
}

function hashOf(seed) {
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = ((h * 33) ^ seed.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Slugify a chat name into a filesystem-safe watch id, made collision-proof
 * by appending a short hash of a stable identity (the conversation id when
 * known, else the full unmodified name). Without this, the lossy slug collides
 * for distinct chats — e.g. every all-non-ASCII name becomes `open-chat`, and
 * names sharing the same normalized first 40 chars map to one id. */
function watchIdFor(chat, stableId) {
  const slug = String(chat || 'open-chat')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'open-chat';
  return slug + '-' + hashOf(String(stableId || chat || ''));
}

async function readWatchState(id) {
  if (!WATCH_ID.test(String(id))) return null;
  try {
    return { ...JSON.parse(await fs.promises.readFile(watchStatePath(id), 'utf8')), watchId: id };
  } catch {
    return null;
  }
}

async function writeWatchState(id, state) {
  const dir = stateDir();
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(dir, 0o700);
  const file = watchStatePath(id);
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

async function listWatchStates() {
  let names;
  try {
    names = await fs.promises.readdir(stateDir());
  } catch {
    return [];
  }
  const out = [];
  for (const name of [...names].sort()) {
    const m = WATCH_FILE.exec(name);
    if (!m) continue;
    try {
      out.push({ ...JSON.parse(await fs.promises.readFile(stateDir() + '/' + name, 'utf8')), watchId: m[1] });
    } catch {
      // Skip corrupt state rather than failing the whole listing.
    }
  }
  return out;
}

/** Fingerprint a chat's list row. Drift-free (no relative timestamp), and the
 * message-bearing part (preview) stays LOCAL — it is never sent in a lick.
 * Callers must only pass a present row: an absent row means it scrolled out of
 * the virtualized left pane, which is not activity, so cmdWatchPoll() skips it
 * rather than fingerprinting the absence. */
function rowFingerprint(row) {
  const unread = row.unread || 0;
  const preview = cleanText(row.preview || '');
  return unread + '\u00a6' + preview;
}

/** Resolve a stored watch to a live list row: by stable conversation id first,
 * then by exact (Unicode-preserved) name. */
function findWatchRow(chats, state) {
  if (state.convId) {
    const byId = chats.find((c) => c.id && c.id === state.convId);
    if (byId) return byId;
  }
  const want = cleanText(state.chatTitle || state.chat);
  return chats.find((c) => cleanText(c.name) === want) || null;
}

async function readCrontab() {
  const r = await exec.spawn(['crontab', '-l']);
  if (r.exitCode === 0) return String(r.stdout || '');
  if (/no crontab/i.test(String(r.stderr || ''))) return '';
  throw new Error('crontab -l: ' + String(r.stderr || r.stdout || 'exit ' + r.exitCode).trim());
}

function watchJobEvery(table) {
  const lines = String(table).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const named = CRON_NAME_LINE.exec(lines[i].trim());
    if (!named || named[1] !== WATCH_CRON_NAME) continue;
    const m = /^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*\s/.exec(String(lines[i + 1] || '').trim());
    return m ? parseInt(m[1], 10) : 0;
  }
  return null;
}

function withoutWatchJob(table) {
  const lines = String(table).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const named = CRON_NAME_LINE.exec(lines[i].trim());
    if (named && named[1] === WATCH_CRON_NAME) {
      i++;
      continue;
    }
    out.push(lines[i]);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out;
}

async function installCrontab(lines) {
  const child = exec.start(['crontab', '-']);
  child.stdin.write(lines.length ? lines.join('\n') + '\n' : '');
  child.stdin.end();
  const r = await child.done;
  if (r.exitCode !== 0) {
    throw new Error('crontab -: ' + String(r.stderr || r.stdout || 'exit ' + r.exitCode).trim());
  }
}

async function ensureWatchCron(everyMinutes) {
  const requested = Math.max(1, Math.min(59, parseInt(everyMinutes, 10) || 2));
  const stored = (await listWatchStates())
    .map((s) => parseInt(s.everyMinutes, 10))
    .filter((n) => n > 0 && n < 60);
  const every = Math.max(1, Math.min(59, Math.min.apply(null, [requested].concat(stored))));
  try {
    const table = await readCrontab();
    const current = watchJobEvery(table);
    if (current === every) return { ok: true, existed: true, everyMinutes: current };
    await installCrontab(
      withoutWatchJob(table).concat(['# name: ' + WATCH_CRON_NAME, '*/' + every + ' * * * * signal watch-poll'])
    );
    return { ok: true, existed: false, reconfigured: current !== null, everyMinutes: every };
  } catch (e) {
    return { ok: false, existed: false, reconfigured: false, everyMinutes: every, out: String((e && e.message) || e) };
  }
}

async function ensureWebhook() {
  const file = webhookPath();
  if (fs.existsSync(file)) return { existed: true, path: file };
  await fs.promises.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
  await fs.promises.writeFile(file, JSON.stringify(webhookConfig(), null, 2) + '\n');
  return { existed: false, path: file };
}

async function removeOwnWebhook() {
  const file = webhookPath();
  let text;
  try {
    text = await fs.promises.readFile(file, 'utf8');
  } catch {
    return;
  }
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  if (JSON.stringify(parsed) === JSON.stringify(webhookConfig())) await fs.promises.rm(file, { force: true });
}

async function pruneWatchCron() {
  const states = await listWatchStates();
  if (states.length) {
    return ensureWatchCron(Math.min.apply(null, states.map((s) => parseInt(s.everyMinutes, 10) || 2)));
  }
  try {
    const table = await readCrontab();
    if (watchJobEvery(table) !== null) await installCrontab(withoutWatchJob(table));
  } catch (e) {
    return { ok: false, out: String((e && e.message) || e) };
  }
  await removeOwnWebhook();
  return { ok: true };
}

async function cmdWatch() {
  const chat = positional.join(' ').trim();
  const every = Math.max(1, parseInt(flags.every || '2', 10) || 2); // MINUTES
  if (flags.scoop !== undefined) {
    cli.die(
      '--scoop is gone: a watch wakes the cone through ~/.slicc/webhooks/' + WATCH_SOURCE + '.json. Drop --scoop and retry.',
      { prefix: 'signal' }
    );
  }
  if (!chat) {
    cli.die('usage: signal watch <name|id> [--every=<minutes>] [--force]', { prefix: 'signal' });
  }

  const data = await listChats();
  const chats = data.chats || [];
  if (!chats.length) {
    cli.die('no chats visible — is Signal Desktop open and its chat list showing?', { prefix: 'signal' });
  }
  let row =
    chats.find((c) => c.id === chat || c.serviceId === chat) ||
    chats.find((c) => cleanText(c.name) === cleanText(chat));
  if (!row) {
    const hits = matchChats(chats, chat);
    if (hits.length === 1) row = hits[0];
    else if (hits.length > 1) {
      console.error('Ambiguous match for "' + chat + '":');
      for (const h of hits.slice(0, 8)) console.error('  - ' + h.name);
      process.exit(1);
    }
  }
  if (!row) cli.die('Chat not found in the visible list: ' + chat, { prefix: 'signal' });

  const chatName = row.name || chat;
  const convId = row.id || null;
  const id = watchIdFor(chatName, convId);

  const existing = await readWatchState(id);
  if (existing && !flags.force) {
    console.error('Already watching "' + chatName + '".');
    console.error('Use --force to replace, or: signal unwatch ' + id);
    process.exit(1);
  }

  const state = {
    watchId: id,
    chat: chatName,
    chatTitle: cleanText(chatName),
    convId: convId,
    everyMinutes: every,
    lastFingerprint: rowFingerprint(row), // seed so the current backlog is not reported
    lastPollAt: new Date().toISOString(),
    fires: 0,
    generation: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
  };
  await writeWatchState(id, state);
  const hook = await ensureWebhook();
  const cron = await ensureWatchCron(every);

  if (flags.json) return cli.out({ ...state, webhook: hook.path, cron });
  console.log('Watching "' + chatName + '" -> cone (webhook "' + WATCH_SOURCE + '")');
  console.log('  Watch ID: ' + id);
  console.log(
    '  Poll:     this watch every ' + every + ' min (crontab job "' + WATCH_CRON_NAME +
      '" runs `signal watch-poll` every ' + (cron.everyMinutes || every) + ' min)'
  );
  console.log('  Webhook:  ' + hook.path);
  console.log('  Stop:     signal unwatch ' + id);
  if (!cron.ok) {
    console.error('  NOTE: could not install the crontab job automatically: ' + (cron.out || ''));
  }
}

async function cmdWatchPoll() {
  const states = await listWatchStates();
  if (!states.length) {
    if (flags.json) return cli.out({ ok: true, watches: 0, fired: [] });
    console.log('no active watches');
    return;
  }
  const data = await listChats();
  const chats = data.chats || [];
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const fired = [];
  const skipped = [];
  for (const state of states) {
    const everyMs = Math.max(1, parseInt(state.everyMinutes, 10) || 2) * 60000;
    const lastMs = Date.parse(state.lastPollAt || '');
    if (Number.isFinite(lastMs) && nowMs - lastMs < everyMs - 15000) {
      skipped.push(state.watchId);
      continue;
    }
    const row = findWatchRow(chats, state);
    state.lastPollAt = now;
    // A row can be absent because the virtualized left pane unmounted it (the
    // user scrolled), not because anything happened. Absence is not activity:
    // leave lastFingerprint untouched so remounting the unchanged row does not
    // read as a change either.
    if (!row) {
      state.lastMissingAt = now;
      await writeWatchState(state.watchId, state);
      continue;
    }
    const fp = rowFingerprint(row);
    // Seed on the first poll so the backlog already on screen is not reported.
    if (state.lastFingerprint == null) {
      state.lastFingerprint = fp;
      await writeWatchState(state.watchId, state);
      continue;
    }
    if (fp === state.lastFingerprint) {
      await writeWatchState(state.watchId, state);
      continue;
    }
    let delivered = false;
    const event = {
      eventId:
        'signal-' +
        state.watchId +
        '-' +
        (state.generation || 'g0') +
        '-' +
        ((state.fires || 0) + 1) +
        '-' +
        hashOf(fp),
      name: WATCH_EVENT,
      data: {
        watchId: state.watchId,
        chat: state.chat,
        convId: state.convId || null,
        // Metadata only — message text never leaves Signal.
        unread: row.unread || 0,
        at: now,
        hint: 'New activity in Signal chat "' + state.chat + '". Run: signal read ' +
          JSON.stringify(state.convId || state.chat),
      },
    };
    try {
      const r = await exec.spawn([
        'agent', 'send', 'cone', '--lick=webhook', '--source', WATCH_SOURCE, JSON.stringify(event),
      ]);
      delivered = r.exitCode === 0;
      if (!delivered) {
        state.lastError = 'agent send exit ' + r.exitCode + ': ' +
          String(r.stderr || r.stdout || '').trim().slice(0, 120);
      }
    } catch (e) {
      state.lastError = 'agent send: ' + String((e && e.message) || e).slice(0, 120);
    }
    if (delivered) {
      state.lastFingerprint = fp;
      state.fires = (state.fires || 0) + 1;
      fired.push(state.watchId);
    }
    await writeWatchState(state.watchId, state);
  }
  if (flags.json) return cli.out({ ok: true, watches: states.length, fired, skipped });
  console.log(
    (fired.length ? 'fired: ' + fired.join(', ') : 'no change (' + states.length + ' watch(es))') +
      (skipped.length ? '; not due: ' + skipped.length : '')
  );
}

async function cmdWatches() {
  const states = await listWatchStates();
  if (flags.json) return cli.out(states);
  if (!states.length) {
    console.log('(no active signal watches)');
    return;
  }
  const rows = [
    ['ID', 'CHAT', 'EVERY', 'FIRES', 'LAST POLL'],
    ...states.map((s) => [
      s.watchId || '',
      (s.chat || '').slice(0, 24),
      (s.everyMinutes || '?') + 'm',
      String(s.fires || 0),
      (s.lastPollAt || '').slice(11, 19) || '-',
    ]),
  ];
  console.log(fmt.table(rows, [24, 24, 6, 6, 10]));
}

async function cmdUnwatch() {
  const id = (positional[0] || '').trim();
  if (!id) cli.die('usage: signal unwatch <watch-id|all>', { prefix: 'signal' });
  const targets =
    id === 'all' ? await listWatchStates() : [await readWatchState(id)].filter(Boolean);
  if (!targets.length) {
    console.log('No matching watch (see: signal watches)');
    return;
  }
  for (const state of targets) {
    await fs.promises.rm(watchStatePath(state.watchId), { force: true });
    console.log('Stopped watching "' + state.chat + '" (' + state.watchId + ')');
  }
  const pruned = await pruneWatchCron();
  if (!pruned.ok) console.error('  NOTE: could not update the crontab: ' + (pruned.out || ''));
}

async function cmdReinject() {
  const states = await listWatchStates();
  if (!states.length) {
    console.log('(no stored watches to reinject)');
    return;
  }
  const hook = await ensureWebhook();
  const every = Math.min.apply(null, states.map((s) => s.everyMinutes || 2));
  const cron = await ensureWatchCron(every);
  console.log(
    (cron.existed
      ? 'crontab job already active (every ' + cron.everyMinutes + ' min)'
      : cron.ok
        ? (cron.reconfigured ? 'crontab job rescheduled' : 'crontab job installed') +
          ' to every ' + cron.everyMinutes + ' min'
        : 'FAILED to install the crontab job (' + (cron.out || '') + ')') +
      ' for ' + states.length + ' watch(es)'
  );
  console.log('webhook ' + hook.path + (hook.existed ? ' present' : ' created'));
}

async function main() {
  switch (subcommand) {
    case 'tabs':
    case 'status':
    case 'tab':
      return cmdTabs();
    case 'chats':
    case 'list':
    case 'ls':
      return cmdChats();
    case 'search':
    case 'find':
      return cmdSearch();
    case 'open':
      return cmdOpen();
    case 'read':
    case 'messages':
    case 'history':
      return cmdRead();
    case 'send':
      return cmdSend();
    case 'watch':
      return cmdWatch();
    case 'watch-poll':
      return cmdWatchPoll();
    case 'watches':
      return cmdWatches();
    case 'unwatch':
      return cmdUnwatch();
    case 'reinject':
      return cmdReinject();
    default:
      console.log(usageText());
      cli.die('unknown subcommand: ' + subcommand, { prefix: 'signal' });
  }
}

await main().catch((e) => {
  console.error('signal: ' + (e && e.message ? e.message : String(e)));
  process.exit(1);
});
