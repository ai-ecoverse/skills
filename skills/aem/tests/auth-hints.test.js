import fs from 'node:fs';
import test, { is, ok } from 'tst';
import { nodeFs } from './node-fs.js';
import { run } from './run.js';

const PAGE = 'https://main--repo--org.aem.page/page';

async function signedOut(script, words, { token, get } = {}) {
  const asked = [];
  const exec = async () => ({ stdout: '', stderr: '', exitCode: 1 });
  exec.spawn = exec;
  const r = await run(script, words, {
    modules: {
      fs: nodeFs(),
      'sliccy:exec': exec,
      'sliccy:skill': {
        config: async () => null,
        token: async (provider) => {
          asked.push(provider);
          if (!token) throw new Error('jerk: unknown provider adobe');
          return token;
        },
      },
      'sliccy:http': { client: () => ({ get }) },
    },
  });
  is(r.exitCode, 1);
  ok(asked.length > 0 && asked.every((provider) => provider === 'adobe'));
  return r.stderr;
}

test('aem without a token says where the token comes from and what works on Helix 6', async () => {
  const err = await signedOut('scripts/aem', ['get', PAGE]);
  ok(err.includes('`jerk adobe get`'), err);
  ok(err.includes('jerk has no built-in "adobe" provider'), err);
  ok(err.includes('aem-ext --tab <command>'), err);
});

test('aem with a refused token says how to sign in again', async () => {
  const get = async () => {
    throw Object.assign(new Error('HTTP 401'), { status: 401 });
  };
  const err = await signedOut('scripts/aem', ['get', PAGE], { token: 'made-up', get });
  ok(err.includes('Sign in again with: jerk adobe create'), err);
});

test('aem-ext without a credential offers the signed-in tab', async () => {
  const words = ['list', '/', '--org', 'o', '--site', 's'];
  const err = await signedOut('scripts/aem-ext', words);
  ok(err.includes('no usable credential'), err);
  ok(err.includes('--tab, with a signed-in api.aem.live tab'), err);
});

test('nothing sends the user to oauth-token, which SLICC 7 does not have', () => {
  for (const file of [
    'scripts/aem',
    'scripts/aem-ext',
    'SKILL.md',
    'references/api-keys.md',
    'references/auth.md',
  ]) {
    const text = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    ok(!text.includes('oauth-token'), file);
  }
});
