const HEADING = /^(?:## (?:Request|Answer)|### Result)$/m;
const CALL = /^`([\w-]+)` (\{\}|\{\n[\s\S]*?\n\})$/gm;
const RESULT_END = /\n```\n(?=\n(?:## (?:Request|Answer)|### Result)\n|$)/;

function blocks(transcript) {
  const out = [];
  let rest = String(transcript);
  for (let at = HEADING.exec(rest); at; at = HEADING.exec(rest)) {
    const kind = at[0].replace(/^#+ /, '');
    rest = rest.slice(at.index + at[0].length);
    const fence = kind === 'Result' && rest.startsWith('\n\n```\n');
    const end = fence ? RESULT_END.exec(rest) : HEADING.exec(rest);
    const text = rest.slice(fence ? '\n\n```\n'.length : 0, end ? end.index : rest.length);
    out.push({ kind, text: fence ? text : text.trim() });
    rest = rest.slice(end ? end.index + (fence ? end[0].length : 0) : rest.length);
  }
  return out;
}

function commandOf(json) {
  try {
    return JSON.parse(json).command || '';
  } catch {
    return '';
  }
}

function toolCalls(transcript) {
  const calls = [];
  const open = [];
  for (const { kind, text } of blocks(transcript)) {
    if (kind === 'Answer')
      for (const [, tool, json] of text.matchAll(CALL)) {
        const call = { tool, command: commandOf(json), chars: 0, result: '' };
        calls.push(call);
        open.push(call);
      }
    const call = kind === 'Result' ? open.shift() : null;
    if (call) Object.assign(call, { result: text, chars: text.length });
  }
  return calls;
}

const turnsIn = (transcript) => blocks(transcript).filter(({ kind }) => kind === 'Answer').length;

const stats = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    n: s.length,
    mean: Math.round(sum / s.length),
    p50: s[s.length >> 1],
    max: s[s.length - 1],
    total: sum,
  };
};

module.exports = { toolCalls, turnsIn, stats };
