#!/usr/bin/env jsh
const fs = require('fs');
const cli = require('sliccy:cli');
const {
  parseArgs,
  loadRates,
  countWords,
  vocabulary,
  tableRow,
  jsonEntry,
} = require('./vocabulary.js');

const P = { prefix: 'check-ai-words' };
const USAGE = 'Usage: check-ai-words <file> [multiplier] [--json]';
const HELP = `check-ai-words — detect overused AI vocabulary against corpus base rates

${USAGE}

  multiplier  flag words used this many times more than expected (default: 3)
  --json      print the counts, rates and confidence as JSON`;

const VERDICTS = {
  high: [
    'Confidence: HIGH',
    'Multiple AI vocabulary indicators significantly exceed base rates.',
  ],
  medium: ['Confidence: MEDIUM', 'Several AI vocabulary indicators exceed base rates.'],
  low: ['Confidence: LOW', 'Few indicators exceed threshold. Could be coincidence.'],
  pass: ['Result: PASS', 'No significant AI vocabulary rate violations detected.'],
};

function confidenceOf(violations) {
  if (violations >= 6) return 'high';
  if (violations >= 3) return 'medium';
  return violations > 0 ? 'low' : 'pass';
}

const args = parseArgs(process.argv.slice(2));
if (args.help) cli.help(HELP);
if (args.unknown) cli.die(`unknown option: ${args.unknown}\n${USAGE}`, P);
const [filePath, multiplierArg] = args.positional;
if (!filePath) cli.die(USAGE, { prefix: '' });
const multiplier = parseFloat(multiplierArg) || 3;

const rates = await loadRates();
let content;
try {
  content = await fs.promises.readFile(filePath, 'utf8');
} catch (err) {
  cli.die(`cannot read ${filePath}: ${err.message}`, P);
}
const totalWords = countWords(content);

if (totalWords === 0 && !args.json) {
  console.log('Input file is empty or contains only whitespace; no analysis to perform.');
  return;
}
if (totalWords > 0 && totalWords < 100) {
  cli.warn(`File has only ${totalWords} words. Results may be unreliable.`);
}

const found = vocabulary(content, totalWords, rates, multiplier);
const flagged = found.filter((entry) => entry.violation);
const instances = found.reduce((sum, entry) => sum + entry.count, 0);
const confidence = confidenceOf(flagged.length);

if (args.json) {
  cli.out({
    file: filePath,
    words: totalWords,
    multiplier,
    instances,
    violations: flagged.length,
    confidence,
    vocabulary: found.map(jsonEntry),
  });
  return;
}

const out = [
  '## AI Word Rate Analysis\n\n',
  `**File:** ${filePath}\n`,
  `**Total words:** ${totalWords}\n`,
  `**Threshold:** ${multiplier}x base rate\n\n`,
  '| Word | Count | Expected | Actual/M | Base/M | Ratio |\n',
  '|------|-------|----------|----------|--------|-------|\n',
  ...found.map(tableRow),
  '\n---\n\n',
  `**AI vocabulary found:** ${instances} instances\n`,
];
if (flagged.length > 0) {
  out.push(`**Violations:** ${flagged.length} words exceed ${multiplier}x threshold\n`);
  out.push(`**Flagged:** ${flagged.map((e) => `${e.word}(${e.count})`).join(' ')}\n`);
}
const [title, detail] = VERDICTS[confidence];
out.push(`\n### ${title}\n${detail}\n`);
process.stdout.write(out.join(''));
