import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export function openLedger(file, { budget, runCap }) {
  const rows = existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  let spent = rows.reduce((total, row) => total + row.cost, 0);
  let held = 0;
  return {
    spent: () => spent,
    reserve() {
      if (spent + held + runCap > budget) return false;
      held += runCap;
      return true;
    },
    settle(row) {
      held -= runCap;
      spent += row.cost;
      appendFileSync(file, `${JSON.stringify(row)}\n`);
    },
  };
}

export function judgeCost(usage, prices) {
  const count = (name) => usage?.[name] ?? 0;
  return (
    (count('inputTokens') * prices.input +
      count('cacheWriteInputTokens') * prices.cacheWrite +
      count('cacheReadInputTokens') * prices.cacheRead +
      count('outputTokens') * prices.output) /
    1e6
  );
}
