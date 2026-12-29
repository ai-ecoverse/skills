import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { is, ok } from 'tst';
import * as argvMod from '../scripts/argv.js';
import * as classifyMod from '../scripts/classify.js';
import * as domainsMod from '../scripts/domains.js';
import * as pipelineMod from '../scripts/pipeline.js';
import * as renderMod from '../scripts/render.js';
import * as sourcesMod from '../scripts/sources.js';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const SNAPSHOT = fs.readFileSync(
  new URL('../assets/tlds-porkbun-2026-09-24.txt', import.meta.url),
  'utf8'
);
const mod = (m) => m.default || m;
const ASSETS = '/opt/user/node_modules/@ai-ecoverse/domain-hoarding/assets';
const OFFLINE = ['--no-rdap', '--no-dns', '--no-whois', '--no-premium', '--quiet'];
const PRICING = {
  status: 'SUCCESS',
  pricing: {
    1: { registration: '20.00' },
    247: {},
    com: { registration: '11.08' },
    aaa: {},
  },
};

const inuse = (names) => names.map((name) => ({ name, availability: 'inuse', trust: 'high' }));

function domainHoarding(args, vfs, { env = {}, answer = inuse } = {}) {
  return run('scripts/domain-hoarding.jsh', args, {
    env,
    modules: {
      fs: vfs,
      os,
      'sliccy:http': {
        client: () => ({
          get: async (p, o) => {
            if (p !== '/services/check') throw new Error(`unexpected GET ${p}`);
            return { results: answer(String(o.params.names).split(',')) };
          },
          post: async (p) => {
            if (p.endsWith('/pricing/get')) return PRICING;
            throw new Error(`unexpected POST ${p}`);
          },
        }),
      },
      'sliccy:pool': async (_n, items, fn) => {
        const res = [];
        for (const it of items) res.push(await fn(it));
        return res;
      },
      'sliccy:skill': { assets: ASSETS },
      './argv.js': mod(argvMod),
      './domains.js': mod(domainsMod),
      './pipeline.js': mod(pipelineMod),
      './sources.js': mod(sourcesMod),
      './render.js': mod(renderMod),
      './classify.js': mod(classifyMod),
    },
  });
}

const withSnapshot = (files = {}) =>
  nodeFs({ [`${ASSETS}/tlds-porkbun-2026-09-24.txt`]: SNAPSHOT, ...files });

test('check --from FILE --json --out FILE reads the list and writes the report', async () => {
  const vfs = withSnapshot({ '/home/names.txt': 'live.com\npage.zip\n' });
  const r = await domainHoarding(
    [
      'check',
      '--from',
      '/home/names.txt',
      '--json',
      '--out',
      '/home/report.json',
      '--no-cache',
      ...OFFLINE,
    ],
    vfs
  );
  is(r.exitCode, 0, r.stderr);
  const doc = JSON.parse(vfs.text('/home/report.json'));
  is(doc.results.map((x) => x.domain).sort(), ['live.com', 'page.zip']);
  ok(doc.results.every((x) => x.tier === 'taken-reserved-blocked'));
});

test('remembered answers live in a private state directory, never under a shared /tmp name', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'domain-hoarding-'));
  try {
    for (const [name, env, dir] of [
      ['XDG_STATE_HOME', { XDG_STATE_HOME: `${root}/xdg`, HOME: root }, 'xdg/domain-hoarding'],
      ['HOME', { HOME: root }, '.local/state/domain-hoarding'],
      ['override', { HOME: root, DOMAIN_HOARDING_CACHE: `${root}/own` }, 'own'],
    ]) {
      const vfs = {
        ...fs,
        promises: {
          ...fs.promises,
          readFile: async (p, o) =>
            String(p).startsWith(ASSETS) ? SNAPSHOT : fs.promises.readFile(p, o),
        },
      };
      const r = await domainHoarding(['check', 'live.com', ...OFFLINE], vfs, {
        env: { TMPDIR: `${root}/tmp`, ...env },
      });
      is(r.exitCode, 0, r.stderr);
      is(fs.readdirSync(path.join(root, dir)), ['ids-answers.json'], name);
      is(fs.statSync(path.join(root, dir)).mode & 0o777, 0o700, name);
      const file = path.join(root, dir, 'ids-answers.json');
      is(fs.statSync(file).mode & 0o777, 0o600, name);
      is(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['live.com'], name);
      ok(!fs.existsSync(`${root}/tmp`), name);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a bad domain dies once with its own message, before any source is asked', async () => {
  const r = await domainHoarding(['check', 'live', '--no-rdap'], withSnapshot(), {
    answer: () => {
      throw new Error('asked');
    },
  });
  is(r.exitCode, 1);
  is(r.stdout, '');
  is(r.stderr.match(/domain-hoarding: /g).length, 1, r.stderr);
  const usage = await domainHoarding(['check', '--no-rdap'], withSnapshot());
  is(usage.exitCode, 1);
  is(usage.stderr, 'domain-hoarding: usage: domain-hoarding check <domain>… [--from FILE]\n');
});

test('exit 2 in --json mode when no source answered', async () => {
  const r = await domainHoarding(
    ['check', 'live.com', '--json', '--no-cache', ...OFFLINE],
    withSnapshot(),
    {
      answer: (names) => names.map((name) => ({ name, availability: 'unsupported', trust: 'low' })),
    }
  );
  is(r.exitCode, 2);
  is(JSON.parse(r.stdout).results[0].tier, 'inconclusive');
});

test('tlds honours --csv and --out', async () => {
  const live = ['tlds', '--live-tlds', '--no-cache', '--quiet'];
  const csv = await domainHoarding([...live, '--csv'], withSnapshot());
  is(csv.exitCode, 0, csv.stderr);
  is(csv.stdout, 'tld,porkbun_usd\ncom,11.08\naaa,\n');
  const vfs = withSnapshot();
  const file = await domainHoarding([...live, '--json', '--out', '/home/tlds.json'], vfs);
  is(file.exitCode, 0, file.stderr);
  is(JSON.parse(vfs.text('/home/tlds.json')).tlds, ['com', 'aaa']);
  is(file.stdout, 'com\naaa\n');
});
