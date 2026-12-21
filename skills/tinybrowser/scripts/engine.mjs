import { readFile } from 'node:fs/promises';
import { instantiate } from '@tinybrowser/wasm/instantiate';
import { createTinyBrowser } from '@tinybrowser/wasm/promise';
import { refuseWebSocket } from './request.mjs';

const CORE_MODULES = ['tinybrowser.core.wasm', 'tinybrowser.core2.wasm', 'tinybrowser.core3.wasm'];

export async function createAnonymousBrowser(fetch) {
  const core = new URL(import.meta.resolve('@tinybrowser/wasm/core.wasm'));
  const bytes = Object.fromEntries(
    await Promise.all(CORE_MODULES.map(async (name) => [name, await readFile(new URL(name, core))]))
  );
  return createTinyBrowser({
    instantiate,
    module: { bytes },
    fetch,
    webSocket: refuseWebSocket,
    files: {},
  });
}
