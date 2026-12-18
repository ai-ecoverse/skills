#!/usr/bin/env jsh
const browser = require('sliccy:browser');
const cli = require('sliccy:cli');

const { flags } = process.argv.parseFlags();

if (flags.help || flags.h) {
  cli.help(`signal-debug — probe the live Signal Desktop DOM

Prints the Signal tab's target id, URL and title, and how many conversation
rows and messages are rendered, to compare against references/dom-surface.md.
Requires SLICC_CDP_URL set to Signal Desktop's DevTools URL.`);
}

const PROBE = `(() => JSON.stringify({
  title: document.title,
  rows: document.querySelectorAll('button.module-conversation-list__item--contact-or-conversation').length,
  messages: document.querySelectorAll('.module-message').length,
  composer: !!document.querySelector('.ql-editor'),
}))()`;

let tab = null;
try {
  tab = await browser.findTab({ urlMatch: /background\.html|Signal\.app/i });
} catch (e) {
  cli.die('could not reach a browser over CDP: ' + String((e && e.message) || e).trim(), { prefix: 'signal-debug' });
}
if (!tab) cli.die('No Signal Desktop tab found. Check SLICC_CDP_URL, then: signal tabs', { prefix: 'signal-debug' });

console.log('tab   ' + tab.targetId);
console.log('url   ' + (tab.url || ''));
console.log('title ' + (tab.title || ''));
const raw = await browser.evalAsync(tab, PROBE);
const probe = typeof raw === 'string' ? JSON.parse(raw) : raw;
console.log('rows     ' + probe.rows);
console.log('messages ' + probe.messages);
console.log('composer ' + (probe.composer ? 'yes' : 'no'));
