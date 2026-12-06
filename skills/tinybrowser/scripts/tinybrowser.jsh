#!/usr/bin/env jsh

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log([
    'tinybrowser text <http(s)-url> [--json]',
    'tinybrowser screenshot <http(s)-url> <output.png> [--json]',
    '',
    'Read page text or save an 800x600 PNG in a fresh TinyBrowser session.',
    'For public sites on Seven, select a connected slicc CLI as the network exit.',
  ].join('\n'));
  return;
}
const path = require('path');
const exec = require('sliccy:exec');
const run = await exec.spawn(['node', path.join(__dirname, 'render.mjs'), ...args]);
if (run.stdout) process.stdout.write(run.stdout);
if (run.stderr) process.stderr.write(run.stderr);
if (run.exitCode) process.exit(run.exitCode);
