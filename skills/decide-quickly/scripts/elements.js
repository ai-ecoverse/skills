// Map a playwright-cli snapshot onto the roles cua-s1 was trained on.
// The model scores Edit, CheckBox, and Button. Links, radios, and selects stay out.

const ROLE_MAP = {
  textbox: 'Edit',
  searchbox: 'Edit',
  checkbox: 'CheckBox',
  button: 'Button',
};

const APP_SUFFIXES = [
  ' - Google Chrome',
  ' - Microsoft Edge',
  ' - Mozilla Firefox',
  ' - Brave',
  ' - Safari',
];

function normalizeFormTitle(title) {
  for (const suffix of APP_SUFFIXES) {
    if (title.endsWith(suffix)) return title.slice(0, -suffix.length);
  }
  return title;
}

function unescapeYaml(value) {
  return value.replace(/\\([\\n"])/g, (_, ch) => (ch === 'n' ? '\n' : ch));
}

const QUOTED_NODE = /^'((?:[^']|'')*)'(?::\s*(.*))?$/;
const PLAIN_NODE = /^([A-Za-z][\w-]*(?: "(?:\\.|[^"\\])*")?(?: \[[^\]]*\])*)(?::\s*(.*))?$/;
const NODE_KEY = /^([A-Za-z][\w-]*)(?: "((?:\\.|[^"\\])*)")?/;

function parseNode(rawLine) {
  const body = /^\s*- (.*)$/.exec(rawLine)?.[1];
  if (!body) return null;
  const quoted = QUOTED_NODE.exec(body);
  const [, text, rawValue = ''] = quoted || PLAIN_NODE.exec(body) || [];
  if (!text) return null;
  const key = quoted ? text.replace(/''/g, "'") : text;
  const [named, role, label = ''] = NODE_KEY.exec(key) || [];
  if (!role) return null;
  const attributes = key.slice(named.length);
  const inQuotes = /^"((?:\\.|[^"\\])*)"/.exec(rawValue);
  return {
    role: role.toLowerCase(),
    label: unescapeYaml(label),
    ref: /\[ref=([^\]]+)\]/.exec(attributes)?.[1],
    checked: /\[checked(?:=true)?\]/.test(attributes),
    value: inQuotes ? unescapeYaml(inQuotes[1]) : rawValue.trim(),
  };
}

function elementsFromSnapshot(snapshot) {
  let title = '';
  const elements = [];

  for (const rawLine of snapshot.split('\n')) {
    const titleMatch = /^(?:- )?Page Title:\s*(.*)$/.exec(rawLine.trim());
    if (titleMatch && !title) {
      title = normalizeFormTitle(titleMatch[1].trim());
      continue;
    }

    const node = parseNode(rawLine);
    const role = node && ROLE_MAP[node.role];
    if (!role) continue;

    const element = {
      role,
      label: node.label,
      index: elements.length,
      token: node.ref || `e${elements.length + 1}`,
    };
    if (role === 'CheckBox') element.checked = node.checked;
    else if (node.value) element.value = node.value;
    elements.push(element);
  }

  return { title, elements };
}

function findRef(form, role, label, { nth, of } = { nth: 1, of: 1 }) {
  const alike = form.elements.filter((element) => element.role === role && element.label === label);
  if (alike.length !== of) {
    const name = `${role} ${JSON.stringify(label)}`;
    throw new Error(
      `the page has ${alike.length} fields like ${name}, the plan had ${of}: plan again`
    );
  }
  return alike[nth - 1].token;
}

module.exports = { normalizeFormTitle, elementsFromSnapshot, findRef };
