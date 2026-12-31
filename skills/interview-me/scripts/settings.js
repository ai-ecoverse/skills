const MINUTES = { min: 1, max: 10, usual: 5 };

const defaults = (kbPath) => ({
  brief: '',
  voice: 'eve',
  webSearch: true,
  xSearch: true,
  webAllowedDomains: [],
  xAllowedHandles: [],
  kbMode: 'local',
  collectionId: null,
  kbPath,
  sessionMinutes: MINUTES.usual,
});

const list = (text) =>
  text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

function yesNo(text, key) {
  if (text !== 'true' && text !== 'false') throw new Error(`${key} must be true or false`);
  return text === 'true';
}

function minutes(text) {
  const value = Number(text);
  if (!(value >= MINUTES.min && value <= MINUTES.max))
    throw new Error(`session_minutes must be between ${MINUTES.min} and ${MINUTES.max}`);
  return value;
}

function knowledge(text) {
  if (text !== 'collection' && text !== 'local')
    throw new Error("kb_mode must be 'collection' or 'local'");
  return text;
}

const KEYS = {
  voice: (value) => ({ voice: value }),
  web_search: (value, key) => ({ webSearch: yesNo(value, key) }),
  x_search: (value, key) => ({ xSearch: yesNo(value, key) }),
  web_domains: (value) => ({ webAllowedDomains: list(value) }),
  x_handles: (value) => ({ xAllowedHandles: list(value) }),
  kb_mode: (value) => ({ kbMode: knowledge(value) }),
  collection: (value) => ({ collectionId: value, kbMode: 'collection' }),
  kb_path: (value) => ({ kbPath: value }),
  session_minutes: (value) => ({ sessionMinutes: minutes(value) }),
};

function apply(config, pairs) {
  let next = config;
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    const key = pair.slice(0, eq);
    if (eq < 1) throw new Error(`expected key=value, got "${pair}"`);
    if (!Object.hasOwn(KEYS, key))
      throw new Error(`unknown setting "${key}"; use ${Object.keys(KEYS).join(', ')}`);
    next = { ...next, ...KEYS[key](pair.slice(eq + 1), key) };
  }
  return next;
}

module.exports = { KEYS, MINUTES, apply, defaults };
