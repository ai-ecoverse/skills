#!/usr/bin/env jsh
const fs = require('fs');
const path = require('path');
const cli = require('sliccy:cli');
const exec = require('sliccy:exec');
const { renderFountain } = require('../assets/render-fountain.js');
const { positional, flags } = process.argv.parseFlags();
const command = positional[0];
if (flags.help || flags.h || !command) {
  cli.help('Usage: fountain render <file.fountain> [--json | --out <file.html>]\n       fountain review <file.fountain> [--title <title>]\n\nRender Fountain as a screenplay. Review queues the source for inline comments;\nit sends through review send -, so install and open the panel first:\nreview install && panel open sprinkle:review. Comments are sent only when the\nuser clicks Send to agent.');
}
try {
  if (!['render', 'review'].includes(command)) cli.die('Use fountain render or fountain review.');
  if (!positional[1]) cli.die('Provide a .fountain source path.');
  const file = path.resolve(process.cwd(), positional[1]);
  const result = renderFountain(await fs.promises.readFile(file, 'utf8'), file);
  if (command === 'render') {
    if (flags.out) {
      const output = path.resolve(process.cwd(), String(flags.out));
      if (output === file) cli.die('Choose a different output path; keep the Fountain source.');
      await fs.promises.writeFile(output, result.html);
      cli.out(flags.json ? { ...result, html: undefined, output } : output);
    } else cli.out(flags.json ? result : result.html);
  } else {
    const id = 'review:' + file;
    const tmp = process.env && typeof process.env.TMPDIR === 'string' ? process.env.TMPDIR : '';
    const parts = tmp.split('/').filter(Boolean);
    const ti = parts.indexOf('tmp');
    const cone = ti >= 0 && parts[ti + 1] ? parts[ti + 1] : undefined;
    const ensure = { action: 'ensure-item', id, path: file, title: flags.title || result.title };
    if (cone) ensure.cone = cone;
    for (const msg of [
      ensure,
      { action: 'open-file', id, path: file, title: flags.title || result.title },
    ]) {
      const send = exec.start(['review', 'send', '-']);
      send.stdin.write(JSON.stringify(msg));
      send.stdin.end();
      const r = await send.done;
      if (r.exitCode !== 0) {
        const detail = String(r.stderr || r.stdout || 'review send failed.').trim();
        cli.die('Install and open the Review panel (review install && panel open sprinkle:review), then retry. ' + detail);
      }
    }
    cli.out(flags.json ? { id, path: file, title: result.title } : 'Sent to Review: ' + file);
  }
} catch (error) {
  if (error?.name === 'NodeExitError') throw error;
  cli.die(error.message, { prefix: 'fountain' });
}
