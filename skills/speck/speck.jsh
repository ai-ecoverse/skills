#!/usr/bin/env jsh
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const exec = require('sliccy:exec');
const browser = require('sliccy:browser');
const cli = require('sliccy:cli');

const P = { prefix: 'speck' };
const HOOK = 'speck-lick';
const WEBHOOK = `${JSON.stringify({ target: 'cone', message: 'Speck instruction' }, null, 2)}\n`;
const JOB = ['# name: speck-poll', '* * * * * speck watch-poll'];
const POLL_MS = 2000;
const POLL_FOR_MS = 55000;

const HELP = `speck — element annotation layer for local HTML pages

Usage:
  speck inject <tabId> [--file <path>]   Turn on hover + click-to-annotate, and send each
                                         instruction to the cone as a webhook lick
  speck collect <tabId>                  Print the page's annotations as JSON
  speck remove <tabId>                   Send what is still waiting, then take the overlay off
  speck watch-poll [--once]              Send waiting instructions (what the crontab job runs)

Options:
  --file <path>    The HTML file behind the page; each lick names it as the file to edit
  --json           Print a JSON result

The tabId is the CDP target ID that \`playwright-cli tab-list\` prints.

Instructions reach the cone within a few seconds: speck keeps a crontab job
(speck-poll) and ~/.slicc/webhooks/${HOOK}.json while a tab is annotated, and
removes both with the last tab. Outside SLICC, where there is no cone, read them
with \`speck collect\`.`;

function parseArgs(argv) {
  const parsed = { json: false, once: false, help: false, file: '', positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') parsed.json = true;
    else if (arg === '--once') parsed.once = true;
    else if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg === '--file' || arg.startsWith('--file=')) {
      parsed.file = arg === '--file' ? argv[++i] : arg.slice('--file='.length);
      if (!parsed.file) cli.die('--file needs a path', P);
    } else if (arg.startsWith('-')) cli.die(`unknown option: ${arg}`, P);
    else parsed.positional.push(arg);
  }
  return parsed;
}

const home = () => process.env.HOME || os.homedir();
const stateDir = () =>
  path.join(process.env.XDG_STATE_HOME || path.join(home(), '.local', 'state'), 'speck');
const tabFile = (tabId) => path.join(stateDir(), `${tabId}.json`);
const webhookFile = () => path.join(home(), '.slicc', 'webhooks', `${HOOK}.json`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readTab(tabId) {
  try {
    return JSON.parse(await fs.promises.readFile(tabFile(tabId), 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function watchedTabs() {
  try {
    const names = await fs.promises.readdir(stateDir());
    return names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

async function writeTab(tabId, tab) {
  await fs.promises.mkdir(stateDir(), { recursive: true, mode: 0o700 });
  await fs.promises.chmod(stateDir(), 0o700);
  const tmp = `${tabFile(tabId)}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, `${JSON.stringify(tab)}\n`, { mode: 0o600 });
    await fs.promises.rename(tmp, tabFile(tabId));
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function readCrontab() {
  const r = await exec.spawn(['crontab', '-l']);
  if (r.exitCode === 0) return r.stdout.split('\n');
  if (/no crontab/i.test(r.stderr)) return [];
  throw new Error(`crontab -l: ${r.stderr.trim() || `exit ${r.exitCode}`}`);
}

async function installCrontab(lines) {
  const child = exec.start(['crontab', '-']);
  child.stdin.write(lines.length ? `${lines.join('\n')}\n` : '');
  child.stdin.end();
  const r = await child.done;
  if (r.exitCode !== 0) throw new Error(`crontab -: ${r.stderr.trim() || `exit ${r.exitCode}`}`);
}

function withoutJob(lines) {
  const kept = lines.filter((line, i) => line.trim() !== JOB[0] && lines[i - 1]?.trim() !== JOB[0]);
  while (kept.length && !kept.at(-1).trim()) kept.pop();
  return kept;
}

async function startWatching() {
  const file = webhookFile();
  if (!fs.existsSync(file)) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, WEBHOOK);
  }
  const lines = await readCrontab();
  const at = lines.findIndex((line) => line.trim() === JOB[0]);
  if (at < 0 || lines[at + 1]?.trim() !== JOB[1]) {
    await installCrontab([...withoutJob(lines), ...JOB]);
  }
}

async function stopWatching(tabId) {
  await fs.promises.rm(tabFile(tabId), { force: true });
  if ((await watchedTabs()).length) return;
  const lines = await readCrontab();
  if (lines.some((line) => line.trim() === JOB[0])) await installCrontab(withoutJob(lines));
  const text = await fs.promises.readFile(webhookFile(), 'utf8').catch(() => '');
  if (text === WEBHOOK) await fs.promises.rm(webhookFile(), { force: true });
}

function pollNow() {
  spawn(process.argv[1], ['watch-poll'], { detached: true, stdio: 'ignore' })
    .on('error', () => {})
    .unref();
}

const hasAgent = async () => (await exec.spawn(['agent', '--help'])).stdout.includes('--lick=');

const PENDING = `(function(){var l=window.__speckElementInstructions;if(!l){try{l=JSON.parse(sessionStorage.getItem('speck-pending')||'[]')}catch(e){l=[]}}return l.filter(function(a){return !a.sent})})()`;

const markSent = (ids) =>
  `(function(ids){var l=window.__speckElementInstructions;if(!l){try{l=JSON.parse(sessionStorage.getItem('speck-pending')||'[]')}catch(e){l=[]}}l.forEach(function(a){if(ids.indexOf(a.id)>=0)a.sent=true});try{sessionStorage.setItem('speck-pending',JSON.stringify(l.filter(function(a){return !a.sent})))}catch(e){}return true})(${JSON.stringify(ids)})`;

async function deliver(tabId, file) {
  const waiting = (await browser.eval(tabId, PENDING)) || [];
  const sent = [];
  let problem = null;
  for (const { id, instruction, element, timestamp } of waiting) {
    const event = {
      eventId: `speck-${tabId}-${id}`,
      name: 'element-instruction',
      data: { instruction, element, file, tabId, timestamp },
    };
    const r = await exec.spawn([
      'agent', 'send', 'cone', '--lick=webhook', '--source', HOOK, JSON.stringify(event),
    ]);
    if (r.exitCode !== 0) {
      problem = new Error(`agent send: ${r.stderr.trim() || `exit ${r.exitCode}`}`);
      break;
    }
    sent.push(id);
  }
  if (sent.length) await browser.eval(tabId, markSent(sent));
  if (problem) throw problem;
  return sent.length;
}

async function isGone(tabId) {
  const r = await exec.spawn(['playwright-cli', 'tab-list']);
  return r.exitCode === 0 && !r.stdout.includes(`[${tabId}]`);
}

const overlay = (tabId, file) => `(function(){if(document.getElementById('speck-style'))return 'already injected';var FILE_PATH=${JSON.stringify(file)};var TAB_ID=${JSON.stringify(tabId)};var style=document.createElement('style');style.id='speck-style';style.textContent='#speck-highlight{position:fixed;top:0;left:0;width:0;height:0;border:2px solid oklch(60% 0.25 350);border-radius:3px;pointer-events:none;z-index:100001;box-sizing:border-box;display:none;opacity:0;transition:top 140ms cubic-bezier(0.22,1,0.36,1),left 140ms cubic-bezier(0.22,1,0.36,1),width 140ms cubic-bezier(0.22,1,0.36,1),height 140ms cubic-bezier(0.22,1,0.36,1),opacity 150ms ease}#speck-tag{position:fixed;background:oklch(15% 0.01 350);color:oklch(99% 0 0);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;font-weight:500;padding:2px 6px;border-radius:3px;z-index:100002;pointer-events:none;white-space:nowrap;display:none;letter-spacing:0.02em;transition:top 140ms cubic-bezier(0.22,1,0.36,1),left 140ms cubic-bezier(0.22,1,0.36,1),opacity 150ms ease}#speck-input-tooltip{position:fixed;z-index:100005;display:none;opacity:0;transform:translateY(6px);transition:opacity 0.25s cubic-bezier(0.22,1,0.36,1),transform 0.3s cubic-bezier(0.22,1,0.36,1);background:oklch(98% 0.005 350/0.92);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border:1px solid oklch(90% 0.01 350/0.6);border-radius:10px;box-shadow:0 8px 32px oklch(0% 0 0/0.12),0 2px 8px oklch(0% 0 0/0.08);font-family:system-ui,-apple-system,sans-serif;font-size:13px;color:oklch(15% 0.01 350);padding:6px 10px;min-width:300px;flex-direction:column;gap:6px}#speck-input-tooltip input{background:oklch(99% 0 0);border:1px solid oklch(90% 0.01 350/0.6);border-radius:6px;color:oklch(15% 0.01 350);font-family:system-ui,-apple-system,sans-serif;font-size:13px;padding:5px 10px;outline:none;width:100%;box-sizing:border-box;transition:border-color 0.15s ease,box-shadow 0.15s ease}#speck-input-tooltip input:focus{border-color:oklch(60% 0.25 350);box-shadow:0 0 0 3px oklch(60% 0.25 350/0.15)}#speck-input-tooltip input::placeholder{color:oklch(55% 0 0)}#speck-input-tooltip .speck-hint{color:oklch(55% 0 0);font-size:11px}@media(prefers-color-scheme:dark){#speck-input-tooltip{background:oklch(20% 0.01 350/0.92);border-color:oklch(35% 0.01 350/0.6);color:oklch(90% 0 0)}#speck-input-tooltip input{background:oklch(25% 0.01 350);border-color:oklch(40% 0.01 350/0.6);color:oklch(95% 0 0)}#speck-input-tooltip input::placeholder{color:oklch(55% 0 0)}#speck-input-tooltip .speck-hint{color:oklch(55% 0 0)}}';document.head.appendChild(style);var hi=document.createElement('div');hi.id='speck-highlight';document.body.appendChild(hi);var tag=document.createElement('div');tag.id='speck-tag';document.body.appendChild(tag);var tooltip=document.createElement('div');tooltip.id='speck-input-tooltip';var inp=document.createElement('input');inp.type='text';inp.placeholder='Improve this element...';var hint=document.createElement('span');hint.className='speck-hint';hint.textContent='Enter to apply \\u00b7 Esc to cancel';tooltip.appendChild(inp);tooltip.appendChild(hint);document.body.appendChild(tooltip);var current=null;var locked=false;var SKIP=new Set(['html','head','body','script','style','link','meta','noscript','br','wbr']);window.__speckElementInstructions=window.__speckElementInstructions||(function(){try{return JSON.parse(sessionStorage.getItem('speck-pending')||'[]')}catch(e){return []}})();function desc(el){var t=el.tagName.toLowerCase();if(el.id)return t+'#'+el.id;if(el.className&&typeof el.className==='string'){var c=el.className.trim().split(/\\s+/).slice(0,2).join('.');if(c)return t+'.'+c;}return t;}function getSelector(el){if(el.id)return'#'+el.id;var path=[];var node=el;while(node&&node!==document.body){var t=node.tagName.toLowerCase();var parent=node.parentElement;if(parent){var siblings=Array.from(parent.children).filter(function(c){return c.tagName===node.tagName});if(siblings.length>1){var idx=siblings.indexOf(node)+1;t+=':nth-of-type('+idx+')';}}path.unshift(t);node=parent;}return path.join(' > ');}function showHighlight(el){if(!el)return;var r=el.getBoundingClientRect();var wasHidden=hi.style.display==='none'||hi.style.opacity==='0';if(wasHidden){hi.style.transition='none';hi.style.top=(r.top-2)+'px';hi.style.left=(r.left-2)+'px';hi.style.width=(r.width+4)+'px';hi.style.height=(r.height+4)+'px';hi.style.display='block';void hi.offsetWidth;hi.style.transition='';hi.style.opacity='1';}else{hi.style.top=(r.top-2)+'px';hi.style.left=(r.left-2)+'px';hi.style.width=(r.width+4)+'px';hi.style.height=(r.height+4)+'px';hi.style.opacity='1';hi.style.display='block';}var tipTop=r.top-20;var tipY=tipTop<4?r.bottom+4:tipTop;var tipX=r.left;if(tipX<4)tipX=4;tag.textContent=desc(el);tag.style.top=tipY+'px';tag.style.left=tipX+'px';tag.style.display='block';tag.style.opacity='1';}function hideHighlight(){hi.style.opacity='0';hi.style.display='none';tag.style.display='none';}function onMouseOver(e){if(locked)return;var el=e.target;if(el===document.body||el===document.documentElement||SKIP.has(el.tagName.toLowerCase()))return;if(tooltip.contains(el)||hi===el||tag===el)return;current=el;showHighlight(el);}function onMouseOut(e){if(locked)return;if(!tooltip.contains(e.relatedTarget)&&e.relatedTarget!==hi&&e.relatedTarget!==tag){hideHighlight();current=null;}}function onClick(e){if(tooltip.contains(e.target))return;e.preventDefault();e.stopPropagation();if(locked&&current){hideHighlight();tooltip.style.opacity='0';tooltip.style.transform='translateY(6px)';setTimeout(function(){tooltip.style.display='none';},250);locked=false;current=null;return;}if(!current)return;locked=true;showHighlight(current);var rect=current.getBoundingClientRect();var barH=60;var gap=8;var top=rect.bottom+gap;if(top+barH+gap>window.innerHeight)top=rect.top-barH-gap;if(top<gap)top=gap;var left=rect.left+(rect.width-320)/2;if(left<10)left=10;if(left+320>window.innerWidth-10)left=window.innerWidth-330;tooltip.style.top=top+'px';tooltip.style.left=left+'px';tooltip.style.display='flex';requestAnimationFrame(function(){tooltip.style.opacity='1';tooltip.style.transform='translateY(0)';});inp.value='';inp.focus();}function onKeyDown(e){if(e.key==='Enter'&&inp.value.trim()){var instruction=inp.value.trim();var elTag=current?current.tagName.toLowerCase():'?';var elClass=current?current.className:'';var elText=current?current.textContent.slice(0,80).trim():'';var selector=current?getSelector(current):'';var outerSnippet=current?current.outerHTML.slice(0,300):'';var annotation={id:Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10),sent:false,instruction:instruction,element:{tag:elTag,class:elClass,text:elText,selector:selector,outerSnippet:outerSnippet},file:FILE_PATH,tabId:TAB_ID,timestamp:Date.now()};window.__speckElementInstructions.push(annotation);try{sessionStorage.setItem('speck-pending',JSON.stringify(window.__speckElementInstructions.filter(function(a){return !a.sent})))}catch(e){}inp.style.borderColor='oklch(65% 0.2 145)';inp.style.boxShadow='0 0 0 3px oklch(65% 0.2 145/0.15)';setTimeout(function(){tooltip.style.opacity='0';tooltip.style.transform='translateY(6px)';setTimeout(function(){tooltip.style.display='none';inp.style.borderColor='';inp.style.boxShadow='';},250);hideHighlight();locked=false;current=null;},350);}if(e.key==='Escape'){tooltip.style.opacity='0';tooltip.style.transform='translateY(6px)';setTimeout(function(){tooltip.style.display='none';},250);hideHighlight();locked=false;current=null;}}document.addEventListener('mouseover',onMouseOver);document.addEventListener('mouseout',onMouseOut);document.addEventListener('click',onClick,true);inp.addEventListener('keydown',onKeyDown);window.__speckCleanup=function(){document.removeEventListener('mouseover',onMouseOver);document.removeEventListener('mouseout',onMouseOut);document.removeEventListener('click',onClick,true);inp.removeEventListener('keydown',onKeyDown);hi.remove();tag.remove();tooltip.remove();style.remove();delete window.__speckCleanup;delete window.__speckElementInstructions;try{sessionStorage.removeItem('speck-pending')}catch(e){}};return 'speck injected'})()`;

const REMOVE = `(function(){if(window.__speckCleanup){window.__speckCleanup();return 'speck removed'}return 'speck not found on this page'})()`;

async function cmdInject(tabId, { file, json }) {
  const status = String(await browser.eval(tabId, overlay(tabId, file)));
  const licks = await hasAgent();
  if (licks) {
    try {
      await writeTab(tabId, { file });
      await startWatching();
    } catch (err) {
      if (status === 'speck injected') await browser.eval(tabId, REMOVE).catch(() => {});
      await stopWatching(tabId).catch(() => {});
      throw err;
    }
    pollNow();
  }
  if (json) {
    cli.out({ tabId, status, file: file || null, licks });
    return;
  }
  console.log(status);
  console.log(
    licks
      ? `Lick-enabled: each annotation reaches the cone as a ${HOOK} webhook lick`
      : 'Not in SLICC, so nothing is sent: read the annotations with speck collect'
  );
  if (file) console.log(`File: ${file}`);
}

async function cmdCollect(tabId) {
  console.log(JSON.stringify((await browser.eval(tabId, 'window.__speckElementInstructions||[]')) || []));
}

async function cmdRemove(tabId, { json }) {
  const tab = await readTab(tabId);
  let delivered = 0;
  let status;
  try {
    if (tab) delivered = await deliver(tabId, tab.file);
    status = String(await browser.eval(tabId, REMOVE));
  } catch (err) {
    if (tab && (await isGone(tabId))) await stopWatching(tabId);
    throw err;
  }
  if (tab) await stopWatching(tabId);
  if (json) cli.out({ tabId, status, delivered });
  else console.log(status);
}

async function pollOnce() {
  let delivered = 0;
  const problems = [];
  for (const tabId of await watchedTabs()) {
    try {
      const tab = await readTab(tabId);
      if (tab) delivered += await deliver(tabId, tab.file);
    } catch (err) {
      if (await isGone(tabId)) await stopWatching(tabId);
      else problems.push(`${tabId}: ${err?.message || err}`);
    }
  }
  return { delivered, problems };
}

async function cmdPoll({ once, json }) {
  const until = Date.now() + (once ? 0 : POLL_FOR_MS);
  let delivered = 0;
  let problems = [];
  while ((await watchedTabs()).length) {
    const round = await pollOnce();
    delivered += round.delivered;
    problems = round.problems;
    if (Date.now() + POLL_MS > until) break;
    await sleep(POLL_MS);
  }
  if (json) cli.out({ delivered, problems, tabs: await watchedTabs() });
  else if (delivered) console.log(`sent ${delivered} instruction(s)`);
  if (problems.length) cli.die(problems.join('\n'), P);
}

const args = parseArgs(process.argv.slice(2));
const [command, tabId] = args.positional;
if (args.help || command === 'help') cli.help(HELP);
const COMMANDS = { inject: cmdInject, collect: cmdCollect, remove: cmdRemove };
if (!command) cli.die(HELP, { prefix: '' });
if (command !== 'watch-poll') {
  if (!Object.hasOwn(COMMANDS, command)) {
    cli.die(`unknown command: ${command}\nValid commands: inject, collect, remove, watch-poll`, P);
  }
  if (!tabId) cli.die(`usage: speck ${command} <tabId>`, P);
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(tabId)) cli.die(`not a tab id: ${tabId}`, P);
}

try {
  if (command === 'watch-poll') await cmdPoll(args);
  else await COMMANDS[command](tabId, args);
} catch (err) {
  cli.die(err?.message || String(err), P);
}
