import { writeFile } from 'node:fs/promises';
import { createTinyBrowser } from '@tinybrowser/wasm';
import { instantiate } from '@tinybrowser/wasm/instantiate';
import {
  createNodeModuleLoader,
  createNodeTransport,
  createNodeWasi,
} from '@tinybrowser/wasm/node';
import { createPlaywright } from '@tinybrowser/wasm/playwright';
import { anonymousFetch, httpUrl } from './request.mjs';

async function main(args) {
  const json = args.includes('--json');
  const [command, input, output, ...extra] = args.filter((arg) => arg !== '--json');
  if (
    !input ||
    extra.length ||
    !((command === 'text' && !output) || (command === 'screenshot' && output))
  ) {
    throw new Error('See tinybrowser --help for usage.');
  }
  const url = httpUrl(input);
  let navigationError;
  const browser = await createTinyBrowser({
    instantiate,
    module: createNodeModuleLoader(import.meta.resolve('@tinybrowser/wasm/core.wasm')),
    wasi: createNodeWasi(),
    transport: createNodeTransport({
      async fetch(url, init) {
        try {
          return await anonymousFetch(url, init);
        } catch (error) {
          navigationError = error;
          throw error;
        }
      },
    }),
  });
  try {
    const context = await createPlaywright(browser).newContext({
      viewport: { width: 800, height: 600 },
    });
    const page = await context.newPage();
    const response = await page.goto(url.href).catch((error) => {
      throw navigationError ?? error;
    });
    if (!response?.ok())
      throw new Error(`HTTP ${response?.status() ?? 'response unavailable'} for ${page.url()}`);
    const result = { url: page.url(), status: response.status(), title: await page.title() };
    if (command === 'text') {
      result.text = await page.locator('body').innerText();
    } else {
      await writeFile(output, await page.screenshot());
      result.path = output;
    }
    console.log(json ? JSON.stringify(result) : (result.text ?? result.path));
  } finally {
    browser.dispose();
  }
}

await main(process.argv.slice(2)).catch((error) => {
  console.error(`tinybrowser: ${error.message}`);
  process.exitCode = 1;
});
