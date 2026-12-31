const SEPARATOR = /[\n;|&()]/;
const LEADING = new Set(
  '! { do else elif env exec if nice nohup then time timeout until while'.split(' ')
);
const NOT_A_CALL = new Set(['--help', '-h', 'help', '--version']);
const LITERAL = /(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g;
const ESCAPES = { n: '\n', t: '\t' };

function closing(text, from) {
  let depth = 1;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === "'") i = Math.max(i, text.indexOf("'", i + 1));
    else if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    if (depth === 0) return i;
  }
  return text.length;
}

export function shellCommands(text) {
  const commands = [];
  let words = [];
  let word = null;
  let quoted = false;
  let heredoc = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  const substitute = (from, to) => {
    commands.push(...shellCommands(text.slice(from, to)));
    word ??= '';
    return to;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '\\') {
      i += 1;
      if (text[i] !== '\n') word = (word ?? '') + (text[i] ?? '');
    } else if (char === '"') {
      quoted = !quoted;
      word ??= '';
    } else if (char === '$' && text[i + 1] === '(') i = substitute(i + 2, closing(text, i + 2));
    else if (char === '`') {
      const end = text.indexOf('`', i + 1);
      i = substitute(i + 1, end < 0 ? text.length : end);
    } else if (quoted) word += char;
    else if (char === "'") {
      const end = text.indexOf("'", i + 1);
      word = (word ?? '') + text.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? text.length : end;
    } else if (char === '#' && word === null) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end - 1;
    } else if (char === '<' && /^<<-?\s*['"]?\w/.test(text.slice(i))) {
      const [all, name] = /^<<-?\s*['"]?(\w+)['"]?/.exec(text.slice(i));
      heredoc = name;
      i += all.length - 1;
    } else if (char === '&' && />$/.test(text.slice(0, i))) word = (word ?? '') + char;
    else if (SEPARATOR.test(char)) {
      endCommand();
      if (char === '\n' && heredoc) {
        const end = new RegExp(`^\\s*${heredoc}$`, 'm').exec(text.slice(i + 1));
        i = end ? i + end.index + end[0].length : text.length;
        heredoc = null;
      }
    } else if (/\s/.test(char)) endWord();
    else word = (word ?? '') + char;
  }
  endCommand();
  return commands;
}

const file = (path = '') => path.split('/').at(-1);

function calls([...words], names) {
  while (words.length && (LEADING.has(words[0]) || /^(\w+=|-|\d)/.test(words[0]))) words.shift();
  const [name, ...args] = words;
  if (/^(ba)?sh$/.test(file(name))) {
    const script = args[args.findIndex((arg) => /^-\w*c$/.test(arg)) + 1];
    return args.some((arg) => /^-\w*c$/.test(arg)) ? countCalls(script ?? '', names) : 0;
  }
  const [command, first] = file(name) === 'jsh' ? args : [name, ...args];
  return names.includes(file(command)) && !NOT_A_CALL.has(first) ? 1 : 0;
}

export const countCalls = (script, names) =>
  shellCommands(script).reduce((total, words) => total + calls(words, names), 0);

function codeOf(input) {
  try {
    return String(JSON.parse(input).code);
  } catch {
    return String(input);
  }
}

function scripts({ name, input }) {
  if (name === 'bash') return [String(input ?? '')];
  if (name !== 'codemode' || !/\bbash\b/.test(input)) return [];
  return [...codeOf(input).matchAll(LITERAL)].map(([, , literal]) =>
    literal.replace(/\\([\s\S])/g, (_, char) => ESCAPES[char] ?? char)
  );
}

export const skillCalls = (tools, names) =>
  tools.flatMap(scripts).reduce((total, script) => total + countCalls(script, names), 0);
