const GATEWAY = 'https://ntfy.sliccy.ai';
const HOOK_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TOPIC = /^[-_A-Za-z0-9]{1,64}$/;
const WATCH_NAME = /^pr-[a-z0-9_-]{1,61}$/;
const WATCH_COMMAND = 'gh pr watch-event';
const NTFY_JOB_NAME = 'ntfy';
const NTFY_JOB = '@reboot ntfy sub --from-config';
const FROM_CONFIG = '^([^ ]*/)?ntfy sub --from-config( |$)';
const REBOOT_FROM_CONFIG = /^@reboot\s+(?:\S*\/)?ntfy\s+sub\s+(?:\S+\s+)*--from-config(?:\s|$)/;
const CRON_NAME_LINE = /^#\s*name:\s*(.*?)\s*$/;

function hashOf(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

function watchName(repo, number) {
  const n = Number(number);
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new TypeError('PR number must be a positive integer');
  const slug = String(repo).toLowerCase();
  const plain = `pr-${slug.replace('/', '-')}-${n}`;
  if (/^[a-z0-9_-]+$/.test(plain) && plain.length <= 64) return plain;
  const tail = `-${n}-${hashOf(`${slug}#${n}`)}`;
  const room = 64 - 'pr-'.length - tail.length;
  const head = slug
    .replace(/[^a-z0-9_-]+/g, '-')
    .slice(0, Math.max(room, 0))
    .replace(/^-+|-+$/g, '');
  return head ? `pr-${head}${tail}` : `pr${tail}`;
}

class Refusal extends Error {}

function splitLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return { lines, eol };
}

const filler = (line) => line.trim() === '' || line.trim().startsWith('#');
const indentOf = (line) => line.length - line.trimStart().length;

function scalar(raw) {
  const text = String(raw)
    .replace(/\s+#.*$/, '')
    .trim();
  if (/^'[^']*'$/.test(text)) return text.slice(1, -1);
  if (/^"[^"\\]*"$/.test(text)) return text.slice(1, -1);
  if (text === '' || /^[^'"&*!|>%@`{[\]#,?:-]/.test(text) || /^-[^\s]/.test(text)) return text;
  return null;
}

function fieldsOf(lines, item) {
  const first = /^(\s*-\s+)(\S.*)$/.exec(lines[item.start]);
  let col = first ? first[1].length : null;
  const fields = {};
  for (let i = item.start; i < item.end; i++) {
    const line = lines[i];
    if (filler(line)) continue;
    let at;
    let rest;
    if (i === item.start) {
      if (!first) continue;
      at = first[1].length;
      rest = first[2];
    } else {
      at = indentOf(line);
      rest = line.slice(at);
      if (col === null) col = at;
    }
    if (at !== col) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*:(?:\s+(.*)|\s*)$/.exec(rest);
    if (kv)
      fields[kv[1]] = {
        line: i,
        prefix: line.slice(0, at),
        value: kv[2] === undefined ? '' : kv[2],
      };
  }
  return fields;
}

function layout(text) {
  const doc = splitLines(text);
  const { lines } = doc;
  let key = -1;
  let seen = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^ *\t/.test(line)) throw new Refusal('it indents with tabs');
    if (filler(line) || /^(---|\.\.\.)(\s|$)/.test(line)) continue;
    if (!seen && /^\s/.test(line)) throw new Refusal('its settings are indented');
    seen = true;
    if (/^\s/.test(line)) continue;
    if (/^["']subscribe["']\s*:/.test(line)) throw new Refusal('its subscribe: key is quoted');
    if (!/^subscribe\s*:/.test(line)) continue;
    if (key !== -1) throw new Refusal('it has two subscribe: keys');
    key = i;
  }
  if (key === -1) return { doc, key, items: [], seq: null, end: -1, flow: false };
  const value = lines[key]
    .replace(/^subscribe\s*:/, '')
    .replace(/(^|\s)#.*$/, '')
    .trim();
  const flow = /^\[\s*\]$/.test(value);
  if (value && !flow) throw new Refusal('its subscribe: list is written on one line');
  let end = key + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (!filler(line) && /^\S/.test(line) && !/^-(\s|$)/.test(line)) break;
    end++;
  }
  while (end > key + 1 && filler(lines[end - 1])) end--;
  const items = [];
  let seq = null;
  for (let i = key + 1; i < end; i++) {
    const line = lines[i];
    if (filler(line)) continue;
    if (flow) throw new Refusal('its subscribe: list is written on one line');
    const dash = /^(\s*)-(\s|$)/.exec(line);
    if (seq === null) {
      if (!dash) throw new Refusal("its subscribe: isn't a list");
      seq = dash[1].length;
    }
    if (dash && dash[1].length === seq) items.push({ start: i });
    else if (indentOf(line) <= seq) throw new Refusal("its subscribe: isn't a list");
  }
  items.forEach((item, i) => {
    item.end = i + 1 < items.length ? items[i + 1].start : end;
    while (item.end > item.start + 1 && filler(lines[item.end - 1])) item.end--;
    item.fields = fieldsOf(lines, item);
  });
  return { doc, key, items, seq, end, flow };
}

function ownEntry(shape) {
  const ours = shape.items.filter(
    (item) => item.fields.command && scalar(item.fields.command.value) === WATCH_COMMAND
  );
  if (ours.length > 1) throw new Refusal(`it has more than one "${WATCH_COMMAND}" entry`);
  return ours[0] || null;
}

function topicsOf(entry) {
  const topic = entry.fields.topic && scalar(entry.fields.topic.value);
  if (typeof topic !== 'string' || !topic)
    throw new Refusal(`its "${WATCH_COMMAND}" entry has no plain topic: line`);
  const list = topic.startsWith(`${GATEWAY}/`) ? topic.slice(GATEWAY.length + 1) : topic;
  if (/[/:]/.test(list))
    throw new Refusal(`its "${WATCH_COMMAND}" entry subscribes to another server than ${GATEWAY}`);
  return list
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

function watchTopics(text) {
  const shape = layout(String(text || ''));
  const entry = ownEntry(shape);
  return { topics: entry ? topicsOf(entry) : [], entries: shape.items.length };
}

function withWatchTopic(text, topic, wanted) {
  if (!WATCH_NAME.test(topic)) throw new TypeError(`not a gh pr watch topic: ${topic}`);
  const source = String(text || '');
  const shape = layout(source);
  const entry = ownEntry(shape);
  const before = entry ? topicsOf(entry) : [];
  if (before.includes(topic) === wanted) return source;
  const expected = wanted ? [...before, topic] : before.filter((t) => t !== topic);
  const lines = [...shape.doc.lines];
  const block = (ind) => [
    `${ind}- topic: ${GATEWAY}/${topic}`,
    `${ind}  command: ${WATCH_COMMAND}`,
  ];
  if (entry && expected.length) {
    const field = entry.fields.topic;
    lines[field.line] = `${field.prefix}topic: ${GATEWAY}/${expected.join(',')}`;
  } else if (entry) {
    const removed = entry.end - entry.start;
    lines.splice(entry.start, removed);
    if (shape.end - removed === shape.key + 1) lines.splice(shape.key, 1);
  } else if (shape.key === -1) {
    lines.push('subscribe:', ...block('  '));
  } else {
    if (shape.flow) lines[shape.key] = 'subscribe:';
    lines.splice(shape.end, 0, ...block(shape.seq === null ? '  ' : ' '.repeat(shape.seq)));
  }
  const out = lines.length ? lines.join(shape.doc.eol) + shape.doc.eol : '';
  const after = watchTopics(out);
  const others = shape.items.length - (entry ? 1 : 0);
  if (
    after.topics.join(',') !== expected.join(',') ||
    after.entries - (expected.length ? 1 : 0) !== others
  ) {
    throw new Refusal(`its layout hides where the "${WATCH_COMMAND}" entry ends`);
  }
  return out;
}

function hasNtfyJob(table) {
  return String(table || '')
    .split('\n')
    .some((line) => REBOOT_FROM_CONFIG.test(line.trim()));
}

function withNtfyJob(table) {
  if (hasNtfyJob(table)) return null;
  const lines = String(table || '').split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  const taken = lines.some((line) => {
    const named = CRON_NAME_LINE.exec(line.trim());
    return named && named[1] === NTFY_JOB_NAME;
  });
  return [...lines, ...(taken ? [] : [`# name: ${NTFY_JOB_NAME}`]), NTFY_JOB];
}

function gatewayFile(url) {
  if (typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === GATEWAY &&
      parsed.pathname.startsWith('/file/') &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

function watchEnvelope(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return { why: "isn't JSON" };
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.event !== 'message') {
    return { why: "isn't an ntfy message" };
  }
  const { topic } = msg;
  if (typeof topic !== 'string' || !WATCH_NAME.test(topic)) {
    return { why: "isn't on a gh pr watch topic" };
  }
  if (msg.hook !== topic) return { topic, why: `didn't come through the hook ${topic}` };
  if (msg.verified !== true) return { topic, why: 'came without a checked GitHub signature' };
  const headers = {};
  if (msg.headers && typeof msg.headers === 'object' && !Array.isArray(msg.headers)) {
    for (const [name, value] of Object.entries(msg.headers)) {
      if (typeof value === 'string') headers[name.toLowerCase()] = value;
    }
  }
  if (msg.attachment !== undefined) {
    const url = msg.attachment && msg.attachment.url;
    if (!gatewayFile(url))
      return { topic, why: `has an attachment that isn't on ${GATEWAY}/file/` };
    return { topic, headers, attachment: url };
  }
  if (typeof msg.message !== 'string') return { topic, why: 'has no message' };
  return { topic, headers, text: msg.message };
}

module.exports = {
  FROM_CONFIG,
  GATEWAY,
  HOOK_NAME,
  NTFY_JOB,
  Refusal,
  TOPIC,
  WATCH_COMMAND,
  WATCH_NAME,
  gatewayFile,
  hasNtfyJob,
  watchEnvelope,
  watchName,
  watchTopics,
  withNtfyJob,
  withWatchTopic,
};
