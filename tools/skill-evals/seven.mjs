import { spawn } from 'node:child_process';
import { constants, mkdtempSync, rmSync } from 'node:fs';
import { cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launchBrowser } from '@ai-ecoverse/slicc-cdp';

export const SEVEN = 'https://seven.sliccy.ai/';
export const PACKAGES = ['node', 'jsh-browser', 'bind'];
const PRESENT = ['installed', 'outdated'];
const PROVIDER = 'amazon-bedrock';
const KEY_NAME = 'AWS_BEARER_TOKEN_BEDROCK';
const PRIVATE = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const attachArgs = (port) => [
  'attach',
  '--cdp',
  `http://127.0.0.1:${port}`,
  '--no-jerk',
  '--no-kernel',
  '--json',
  ...PRIVATE.flatMap((range) => ['--deny', range]),
];

export const GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan',
  '--use-angle=vulkan',
  '--use-vulkan=native',
  '--disable-vulkan-surface',
  '--enable-gpu',
];

export const browserOptions = (gpu, platform = process.platform) =>
  gpu && platform === 'linux' ? { args: GPU_ARGS, sandbox: false } : {};

export function hostEnv(home, env = process.env) {
  return {
    PATH: env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    SLICC_NO_TELEMETRY: '1',
    NO_COLOR: '1',
  };
}

export async function waitFor(check, { ms, every = 1000, what }) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await check().catch((error) => ({ error: error.message }));
    if (last === true || last?.done) return last;
    await sleep(every);
  }
  throw new Error(`${what} not ready within ${Math.round(ms / 1000)} s: ${JSON.stringify(last)}`);
}

export async function openPage(client, url, init) {
  const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
  const session = await client.attach(targetId);
  await client.send('Page.enable', {}, session);
  await client.send('Runtime.enable', {}, session);
  await client.send('Page.addScriptToEvaluateOnNewDocument', { source: init }, session);
  await client.send('Page.navigate', { url }, session);
  const evaluate = async (fn, ...args) => {
    const { result, exceptionDetails } = await client.send(
      'Runtime.evaluate',
      {
        expression: `(${fn})(...${JSON.stringify(args)})`,
        awaitPromise: true,
        returnByValue: true,
      },
      session,
      30 * 60_000
    );
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return { targetId, session, evaluate };
}

export function untilLinked(link, ms) {
  let said = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`slicc attach did not link in time: ${said}`)),
      ms
    );
    const settle = (finish, value) => {
      clearTimeout(timer);
      finish(value);
    };
    const hear = (data) => {
      said = `${said}${data}`.slice(-4000);
      if (/"linked"/.test(said)) settle(resolve);
    };
    link.stdout.on('data', hear);
    link.stderr.on('data', hear);
    link.on('error', (error) => settle(reject, error));
    link.on('exit', (code) => settle(reject, new Error(`slicc attach exited ${code}: ${said}`)));
  });
}

const live = new Map();
let ending = null;

const discard = async (home) => {
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
  live.delete(home);
};

async function killAll() {
  await Promise.allSettled([...live.values()].map((kill) => kill()));
  for (const home of live.keys()) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}

export const endAll = () => {
  ending ??= killAll();
  return ending;
};

export async function boot(
  { slicc = 'slicc', url = SEVEN, headless = true, template, gpu = false, log = console.log } = {},
  { launch = launchBrowser, dial = connect, open = openPage, settle = 2000 } = {}
) {
  if (ending) return new Promise(() => {});
  const home = mkdtempSync(join(tmpdir(), 'skill-evals-'));
  let launching;
  let browser;
  let link;
  let client;
  live.set(home, async () => {
    link?.kill('SIGTERM');
    await (await launching)?.close();
  });
  const stop = async () => {
    link?.kill('SIGTERM');
    await client?.send('Browser.close').catch(() => {});
    if (client) await sleep(settle);
    await browser?.close().catch(() => {});
  };
  const close = async () => {
    await stop();
    await discard(home);
  };
  try {
    if (template)
      await cp(join(template, 'chrome'), join(home, 'chrome'), {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        filter: (path) => !/\/Singleton[A-Z][a-z]+$/.test(path),
      });
    if (ending) return new Promise(() => {});
    launching = launch({ userDataDir: join(home, 'chrome'), headless, ...browserOptions(gpu) });
    browser = await launching;
    client = await dial({ url: `http://127.0.0.1:${browser.port}` });
    const page = await open(client, url, 'globalThis.sliccKernelDebug = true;');
    const at = Date.now();
    const since = () => `${Math.round((Date.now() - at) / 1000)} s`;
    await waitFor(() => page.evaluate(() => typeof globalThis.sliccKernelClient === 'function'), {
      ms: 300_000,
      what: 'the kernel',
    });
    log(`kernel up after ${since()}`);
    link = spawn(slicc, attachArgs(browser.port), {
      env: hostEnv(home),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await untilLinked(link, 90_000);
    log(`linked after ${since()}`);
    await waitFor(
      () =>
        page.evaluate(() => {
          const { updates, settings, vault } = document.querySelector('slicc-app').model;
          const state = vault.availability();
          const accounts = settings.accounts().length;
          return { done: updates.ready() && accounts > 0 && state === 'ready', accounts, state };
        }),
      { ms: 600_000, what: 'the agent' }
    );
    log(`agent and vault ready after ${since()}`);
    const shell = (script, { user, stdin } = {}) =>
      page.evaluate(
        async (script, user, stdin) => {
          const client = await globalThis.sliccKernelClient();
          const who = user
            ? {
                cwd: `/home/${user}`,
                user,
                tag: JSON.stringify({ kind: 'agent', agentId: `cone:${user}` }),
              }
            : { cwd: '/root' };
          const { status, stdout, stderr } = await client.run(['bash', '-c', script], {
            ...who,
            ...(stdin === undefined ? {} : { stdin }),
          });
          return { status, stdout: stdout ?? '', stderr: stderr ?? '' };
        },
        script,
        user ?? null,
        stdin
      );
    return { port: browser.port, home, client, page, shell, stop, close, slicc };
  } catch (error) {
    await close();
    throw error;
  }
}

async function gpuName() {
  const adapter = await navigator.gpu?.requestAdapter();
  const { vendor, architecture, isFallbackAdapter } = adapter?.info ?? {};
  return !adapter || isFallbackAdapter || architecture === 'swiftshader'
    ? null
    : `${vendor} ${architecture}`;
}

const must = async (work, what) => {
  const { status, stdout, stderr } = await work;
  if (status !== 0) throw new Error(`${what} exited ${status}: ${(stderr || stdout).slice(-500)}`);
  return stdout;
};

export async function installPackages(seven, ids = PACKAGES) {
  const rows = () =>
    seven.page.evaluate((ids) => {
      const model = document.querySelector('slicc-app').model;
      const states = model.updates
        .packages()
        .filter(({ id }) => ids.includes(id))
        .map(({ id, state }) => [id, state]);
      return { tools: document.documentElement.dataset.tools, ...Object.fromEntries(states) };
    }, ids);
  await waitFor(async () => ({ done: (await rows()).tools === 'settled', ...(await rows()) }), {
    ms: 300_000,
    what: 'the base tools',
  });
  await seven.page.evaluate(
    async (ids, present) => {
      const { updates } = document.querySelector('slicc-app').model;
      for (const id of ids) {
        const row = () => updates.packages().find((row) => row.id === id);
        let failure = null;
        for (let tries = 0; tries < 2 && !present.includes(row()?.state); tries += 1)
          failure = await updates.actPackage(id, 'install').then(
            () => null,
            (error) => `${error.message} ${row()?.log?.slice(-300) ?? ''}`
          );
        if (failure) throw new Error(failure);
      }
    },
    ids,
    PRESENT
  );
  await waitFor(
    async () => {
      const state = await rows();
      return { done: ids.every((id) => PRESENT.includes(state[id])), ...state };
    },
    { ms: 300_000, what: 'the packages' }
  );
}

export async function prepare({ ready = async () => {}, ...options }, deps) {
  const seven = await boot(options, deps);
  try {
    await installPackages(seven);
    await ready(seven);
    await seven.stop();
    return { dir: seven.home, remove: () => discard(seven.home) };
  } catch (error) {
    await seven.close();
    throw error;
  }
}

export async function installSkill(seven, { skill, archive, packaged }) {
  await must(
    seven.shell(
      `set -e; mkdir -p /usr/share/skills; base64 -d | tar -xz -C /usr/share/skills; ${
        packaged ? `cd /opt/user && pnpm add file:/usr/share/skills/${skill}` : 'true'
      }`,
      { stdin: archive.toString('base64') }
    ),
    `installing ${skill}`
  );
}

export async function setUpSkill(seven, { skill, setup, gpu }) {
  const adapter = gpu && (await seven.page.evaluate(gpuName));
  if (gpu && !adapter) throw new Error(`${skill} needs a GPU, and this browser has none`);
  return setup ? must(seven.shell(setup, { user: 'cone' }), `setting up ${skill}`) : '';
}

export async function installedSkills(seven) {
  const out = await must(
    seven.shell('mkdir -p /usr/share/skills; ls /usr/share/skills'),
    'listing skills'
  );
  return out.split('\n').filter(Boolean);
}

export const sliccVersion = async (seven) =>
  (await must(seven.shell('. /etc/os-release; echo "$VERSION_ID"'), 'os-release')).trim();

export async function connectModel(seven, { model, key }) {
  const state = await seven.page.evaluate(
    async (provider, name, key, model) => {
      const { vault, settings, agent } = document.querySelector('slicc-app').model;
      const entry = globalThis.sliccValueEntry;
      globalThis.sliccValueEntry = false;
      try {
        await vault.put(name, key, undefined, { kind: 'model', provider });
      } finally {
        globalThis.sliccValueEntry = entry;
      }
      await settings.connect(provider);
      const account = () => settings.accounts().find(({ id }) => id === provider)?.status;
      for (let i = 0; i < 120 && account() !== 'connected'; i += 1)
        await new Promise((resolve) => setTimeout(resolve, 500));
      await agent.setModel('cone', model);
      const cone = () => agent.list().find(({ id }) => id === 'cone')?.model;
      for (let i = 0; i < 40 && cone() !== model; i += 1)
        await new Promise((resolve) => setTimeout(resolve, 250));
      return { account: account(), model: cone() };
    },
    PROVIDER,
    KEY_NAME,
    key,
    model
  );
  if (state.account !== 'connected' || state.model !== model)
    throw new Error(`model account not ready: ${JSON.stringify(state)}`);
}

export const conversations = (seven) =>
  seven.page.evaluate(async () => {
    const { agent } = document.querySelector('slicc-app').model;
    const agents = [];
    for (const { id, status } of agent.list()) {
      for (let i = 0; i < 100 && agent.hasOlder(id); i += 1) await agent.older(id);
      agents.push({ id, status, messages: agent.messages(id) });
    }
    return agents;
  });

export const spentSoFar = (seven) =>
  seven.page.evaluate(() => {
    const { agent } = document.querySelector('slicc-app').model;
    let cost = 0;
    for (const { id } of agent.list())
      for (const message of agent.messages(id)) cost += message.usage?.cost ?? 0;
    return cost;
  });

export const stopAgents = (seven) =>
  seven.page.evaluate(async () => {
    const { agent } = document.querySelector('slicc-app').model;
    for (const { id } of agent.list()) await agent.stop(id);
  });

export async function screenshotTabs(seven, { url = SEVEN } = {}) {
  const { targetInfos } = await seven.client.send('Target.getTargets');
  const tabs = targetInfos.filter(
    (target) => target.type === 'page' && /^https?:/.test(target.url) && !target.url.startsWith(url)
  );
  const shots = [];
  for (const tab of tabs) {
    const session = await seven.client.attach(tab.targetId).catch(() => null);
    if (!session) continue;
    const shot = await seven.client
      .send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }, session, 10_000)
      .catch(() => null);
    await seven.client.send('Target.detachFromTarget', { sessionId: session }).catch(() => {});
    if (shot?.data) shots.push({ url: tab.url, base64: shot.data, format: 'jpeg' });
  }
  return shots;
}
