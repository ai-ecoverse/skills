import { readFileSync } from 'node:fs';

export function stripShebang(source) {
  if (!source.startsWith('#!')) return source;
  const newline = source.indexOf('\n');
  return newline === -1 ? '' : `\n${source.slice(newline + 1)}`;
}

export function readScript(file) {
  return stripShebang(readFileSync(file, 'utf8'));
}

export function exitGate(make, sinks) {
  let first;
  let marks;
  return {
    exit(...args) {
      if (first === undefined) {
        first = make(...args);
        marks = sinks().map((sink) => sink.length);
      }
      throw first;
    },
    settle(error) {
      if (first === undefined) return error;
      sinks().forEach((sink, i) => {
        sink.length = marks[i];
      });
      return first;
    },
  };
}
