import { writeFile } from 'node:fs/promises';
import { createAnonymousBrowser } from './engine.mjs';
import { anonymousFetch, httpUrl } from './request.mjs';

const VIEWPORT = { width: 800, height: 600 };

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
  const browser = await createAnonymousBrowser(async (url, init) => {
    try {
      return await anonymousFetch(url, init);
    } catch (error) {
      navigationError = error;
      throw error;
    }
  });
  try {
    const tab = browser.createUserContext().createTab();
    tab.setViewport(VIEWPORT.width, VIEWPORT.height);
    const navigation = await tab
      .navigate(url.href, { waitUntil: 'load', timeoutMs: 30_000 })
      .catch((error) => {
        throw navigationError ?? error;
      });
    if (!navigation.ok)
      throw (
        navigationError ?? new Error(`Navigation failed: ${navigation.error ?? navigation.reason}`)
      );
    const status = navigation.status;
    if (!(status >= 200 && status < 300))
      throw new Error(`HTTP ${status ?? 'response unavailable'} for ${tab.url()}`);
    const result = { url: tab.url(), status, title: tab.title() };
    if (command === 'text') {
      result.text = tab.text();
    } else {
      await writeFile(output, await tab.captureScreenshot(VIEWPORT));
      result.path = output;
    }
    console.log(json ? JSON.stringify(result) : (result.text ?? result.path));
  } finally {
    await browser.close();
  }
}

await main(process.argv.slice(2)).catch((error) => {
  console.error(`tinybrowser: ${error.message}`);
  process.exitCode = 1;
});
