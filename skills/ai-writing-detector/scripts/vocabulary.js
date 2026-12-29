const fs = require('fs');
const path = require('path');

const RATES_FILE = path.join(__dirname, '..', 'references', 'ai_word_rates.txt');

function parseArgs(argv) {
  const parsed = { json: false, help: false, positional: [], unknown: null };
  for (const arg of argv) {
    if (arg === '--json') parsed.json = true;
    else if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg.startsWith('-') && !parsed.unknown) parsed.unknown = arg;
    else parsed.positional.push(arg);
  }
  return parsed;
}

async function loadRates() {
  const rates = {};
  for (const line of (await fs.promises.readFile(RATES_FILE, 'utf8')).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [word, rate] = trimmed.split(':');
    if (word && rate) rates[word.trim()] = parseFloat(rate.trim());
  }
  return rates;
}

const countWords = (content) => content.split(/\s+/).filter((w) => w.length > 0).length;

function vocabulary(content, totalWords, rates, multiplier) {
  const lowercase = content.toLowerCase();
  const found = [];
  for (const [word, baseRate] of Object.entries(rates)) {
    const matches = lowercase.match(new RegExp(`\\b${word}\\b`, 'gi'));
    if (!matches) continue;
    const count = matches.length;
    const expected = ((totalWords * baseRate) / 1000000).toFixed(2);
    const actualRate = ((count * 1000000) / totalWords).toFixed(2);
    const ratio =
      parseFloat(expected) > 0.01
        ? (count / parseFloat(expected)).toFixed(1)
        : (parseFloat(actualRate) / baseRate).toFixed(1);
    const violation = parseFloat(actualRate) > baseRate * multiplier;
    found.push({ word, count, expected, actualRate, baseRate, ratio, violation });
  }
  return found;
}

function tableRow(entry) {
  const { word, count, expected, actualRate, baseRate, ratio, violation } = entry;
  return violation
    ? `| **${word}** | ${count} | ${expected} | ${actualRate} | ${baseRate} | **${ratio}x** |\n`
    : `| ${word} | ${count} | ${expected} | ${actualRate} | ${baseRate} | ${ratio}x |\n`;
}

const jsonEntry = (entry) => ({
  word: entry.word,
  count: entry.count,
  expected: Number(entry.expected),
  ratePerMillion: Number(entry.actualRate),
  basePerMillion: entry.baseRate,
  ratio: Number(entry.ratio),
  violation: entry.violation,
});

module.exports = { parseArgs, loadRates, countWords, vocabulary, tableRow, jsonEntry };
