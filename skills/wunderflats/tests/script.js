import { readFileSync } from 'node:fs';

export function stripShebang(source) {
  if (!source.startsWith('#!')) return source;
  const newline = source.indexOf('\n');
  return newline === -1 ? '' : `\n${source.slice(newline + 1)}`;
}

export function readScript(file) {
  return stripShebang(readFileSync(file, 'utf8'));
}
