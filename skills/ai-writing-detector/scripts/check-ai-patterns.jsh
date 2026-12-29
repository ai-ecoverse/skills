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

const P = { prefix: 'check-ai-patterns' };
const DASH_THRESHOLD = 5;
const USAGE = 'Usage: check-ai-patterns <file> [multiplier] [--json]';
const HELP = `check-ai-patterns — AI pattern checker (vocabulary rates, em-dash usage, structural patterns)

${USAGE}

  multiplier  flag words used this many times more than expected (default: 3)
  --json      print every section and the score as JSON`;

const PHRASES = [
  ['it.s important to (note|remember|consider)', 'Hedging preamble'],
  ['it.s worth (noting|mentioning)', 'Worth noting'],
  ['in today.s world', "In today's world"],
  ['in this (article|guide|post)', 'Article opener'],
  ['let.s (dive|delve)', "Let's dive/delve"],
  ['at the end of the day', 'At the end of the day'],
  ['in conclusion', 'In conclusion'],
  ['to sum up', 'To sum up'],
  ['not only .+? but also', 'Not only...but also'],
  ['it.s not (just|simply) .+?, it.s', "It's not X, it's Y"],
  ['(stands|serves) as a testament', 'Testament phrase'],
  ['plays a (vital|crucial|pivotal|significant) role', 'Plays X role'],
  ['(rich|complex) tapestry', 'Tapestry metaphor'],
  ['navigat(e|ing) the .+? landscape', 'Navigate landscape'],
  ['embark on a journey', 'Embark journey'],
  ['beacon of', 'Beacon of'],
  ['despite .+? challenges', 'Despite challenges'],
];

const JUXTAPOSITIONS = [
  ['not (just|simply|merely|only) [^.!?]{1,40}, but', 'Not just X, but Y'],
  ['not about [^.!?]{1,30}it.s about', "Not about X, it's about Y"],
  ['it.s not [^.!?]{1,30}it.s', "It's not X, it's Y"],
  ['not only [^.!?]{1,60}but also', 'Not only...but also'],
  ['more than (just |simply |merely )[a-z]', 'More than just X'],
  ['go(es)? beyond [^.!?]{5,30}to', 'Goes beyond X to Y'],
];

const VERDICTS = {
  high: [
    'Confidence: HIGH',
    'Multiple strong indicators of AI-generated content across categories.',
  ],
  medium: ['Confidence: MEDIUM', 'Several indicators present. Content warrants closer review.'],
  low: [
    'Confidence: LOW',
    'Few indicators detected. Likely human-written or well-edited AI.',
  ],
  pass: ['Result: PASS', 'No significant AI patterns detected.'],
};

function countPatterns(lowercase, patterns) {
  return patterns
    .map(([source, label]) => ({
      label,
      count: (lowercase.match(new RegExp(source, 'gi')) || []).length,
    }))
    .filter((entry) => entry.count > 0);
}

const sum = (entries) => entries.reduce((total, entry) => total + entry.count, 0);
const list = (entries) => `${entries.map((e) => `- **${e.label}**: ${e.count}`).join('\n')}\n`;

function scoreOf(dashOveruse, violations, phraseCount) {
  let score = dashOveruse ? 2 : 0;
  if (violations >= 6) score += 3;
  else if (violations >= 3) score += 2;
  else if (violations >= 1) score += 1;
  if (phraseCount >= 3) score += 2;
  else if (phraseCount >= 1) score += 1;
  return score;
}

function confidenceOf(score) {
  if (score >= 5) return 'high';
  if (score >= 3) return 'medium';
  return score >= 1 ? 'low' : 'pass';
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
const lowercase = content.toLowerCase();
const totalWords = countWords(content);

if (totalWords === 0 && !args.json) {
  console.log('Input file is empty or contains only whitespace; no analysis to perform.');
  return;
}

const emDashes = (content.match(/\u2014/g) || []).length;
const doubleHyphens = (content.match(/--/g) || []).length;
const totalDashes = emDashes + doubleHyphens;
const dashRate = totalWords > 0 ? ((totalDashes * 1000) / totalWords).toFixed(2) : '0';
const dashOveruse = parseFloat(dashRate) > DASH_THRESHOLD;

const found = vocabulary(content, totalWords, rates, multiplier);
const flagged = found.filter((entry) => entry.violation);

const phrases = countPatterns(lowercase, PHRASES);
const juxtapositions = countPatterns(lowercase, JUXTAPOSITIONS);
const phraseCount = sum(phrases) + sum(juxtapositions);

const score = scoreOf(dashOveruse, flagged.length, phraseCount);
const confidence = confidenceOf(score);

if (args.json) {
  cli.out({
    file: filePath,
    words: totalWords,
    multiplier,
    dashes: {
      em: emDashes,
      doubleHyphen: doubleHyphens,
      total: totalDashes,
      ratePerThousand: Number(dashRate),
      threshold: DASH_THRESHOLD,
      overuse: dashOveruse,
    },
    vocabulary: found.map(jsonEntry),
    violations: flagged.length,
    phrases,
    juxtapositions,
    phraseCount,
    score,
    maxScore: 7,
    confidence,
  });
  return;
}

const out = [
  '# AI Pattern Analysis Report\n\n',
  `**File:** \`${filePath}\`\n`,
  `**Total words:** ${totalWords}\n`,
  `**Analysis date:** ${new Date().toISOString().slice(0, 10)}\n\n`,
  '## 1. Em-Dash Analysis\n\n',
  `- Em-dashes (—): ${emDashes}\n`,
  `- Double-hyphens (--): ${doubleHyphens}\n`,
  `- **Total:** ${totalDashes}\n`,
  `- **Rate:** ${dashRate} per 1000 words\n`,
  `- **Threshold:** ${DASH_THRESHOLD} per 1000 words\n\n`,
  dashOveruse
    ? `⚠️  **Em-dash overuse detected** (${dashRate} > ${DASH_THRESHOLD})\n\n`
    : '✓ Em-dash rate within normal range\n\n',
  '## 2. Vocabulary Analysis\n\n',
  `Checking ${multiplier}x threshold against corpus base rates...\n\n`,
  '| Word | Count | Expected | Rate/M | Base/M | Ratio |\n',
  '|------|-------|----------|--------|--------|-------|\n',
  ...found.map(tableRow),
  `\n**AI vocabulary instances:** ${sum(found)}\n`,
];
if (flagged.length > 0) {
  out.push(`**Violations:** ${flagged.length} words exceed ${multiplier}x threshold\n`);
  out.push(`**Flagged:** ${flagged.map((e) => `${e.word}(${e.count})`).join(' ')}\n`);
}
out.push('\n## 3. Phrase Patterns\n\n');
if (juxtapositions.length > 0) {
  out.push(`**Forced juxtapositions found:** ${sum(juxtapositions)}\n`, list(juxtapositions), '\n');
}
if (phraseCount > 0) out.push(`**AI phrases found:** ${phraseCount}\n`, list(phrases));
else out.push('No common AI phrases detected.\n');
const [title, detail] = VERDICTS[confidence];
out.push(
  '\n## 4. Summary\n\n',
  '| Category | Finding |\n',
  '|----------|--------|\n',
  `| Em-dash rate | ${dashRate} per 1000 words |\n`,
  `| Vocabulary violations | ${flagged.length} |\n`,
  `| AI phrases | ${phraseCount} |\n`,
  `| **Score** | ${score} / 7 |\n\n`,
  `### ${title}\n${detail}\n`
);
process.stdout.write(out.join(''));
