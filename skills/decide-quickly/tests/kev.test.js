import test, { is, ok } from 'tst';
import { withWorld } from './world.js';

const QUESTION = 'billing:noul:Is this about billing?';
const HUB = 'https://huggingface.co/ai-ecoverse/kev.js/resolve/main/kev-0.8b';
const hub = { [`${HUB}/manifest.json`]: '{}', [`${HUB}/m`]: 'mm' };

function kevLibrary({ fail = [], response = {} } = {}) {
  const loads = [];
  const asked = [];
  return {
    loads,
    asked,
    modelFiles: () => [{ path: 'm', bytes: 2 }],
    loadKev: async (read, options) => {
      loads.push({ read, options });
      if (fail.includes(options.executionProviders[0])) throw new Error('no adapter');
      return {
        systemOne: async (request, given) => {
          asked.push({ ...request, given });
          return { answers: { billing: { type: 'noul', noul: 0.91 } }, ...response };
        },
      };
    },
  };
}

const ask = (world, library, ...words) =>
  world.run('kev', words, { '@ai-ecoverse/kev.js': library });

test('a piped text is scored with the downloaded weights', async () => {
  await withWorld({ hub, stdin: 'I was charged twice.\n' }, async (world) => {
    const library = kevLibrary();
    const r = await ask(world, library, 'ask', QUESTION, '--date-facts');
    is([r.exitCode, r.stdout], [0, 'billing\tyes\t0.91\n'], r.stderr);
    is(library.asked, [
      {
        state: 'I was charged twice.',
        questions: { billing: { type: 'noul', instructions: 'Is this about billing?' } },
        given: { dateFacts: true },
      },
    ]);
    const [{ read, options }] = library.loads;
    is(new TextDecoder().decode(await read('m')), 'mm');
    is([options.variant, options.truncateStates, options.cacheName], ['q8f32', true, null]);
    is([options.executionProviders, world.loaded], [['wasm'], ['wasm']]);
  });
});

test('--json prints the response, and --json before the question does not swallow it', async () => {
  await withWorld({ hub }, async (world) => {
    const state = world.file('t.txt', 'text');
    const r = await ask(world, kevLibrary(), 'ask', '--json', QUESTION, '--state', state);
    is(r.exitCode, 0, r.stderr);
    is(JSON.parse(r.stdout), { answers: { billing: { type: 'noul', noul: 0.91 } } });
  });
});

test('a failed WebGPU session is retried on WASM', async () => {
  await withWorld({ hub, stdin: 'x', gpu: true }, async (world) => {
    const r = await ask(world, kevLibrary({ fail: ['webgpu'] }), 'ask', QUESTION);
    is(r.exitCode, 0, r.stderr);
    is(world.loaded, ['webgpu', 'wasm']);
    ok(r.stderr.includes('webgpu failed (no adapter); retrying on wasm'), r.stderr);
  });
});

test('when no session opens, kev fails in --json mode too', async () => {
  await withWorld({ hub, stdin: 'x', gpu: true }, async (world) => {
    const library = kevLibrary({ fail: ['webgpu', 'wasm'] });
    const r = await ask(world, library, 'ask', QUESTION, '--json');
    is([r.exitCode, r.stdout], [1, '']);
    ok(r.stderr.endsWith('kev: no adapter\n'), r.stderr);
  });
});

test('a text that was cut is reported on stderr', async () => {
  await withWorld({ hub, stdin: 'x' }, async (world) => {
    const response = { truncated: true, usage: { state_tokens_used: 65536 } };
    const r = await ask(world, kevLibrary({ response }), 'ask', QUESTION);
    ok(r.stderr.includes('kev: read only the first 65536 tokens\n'), r.stderr);
  });
});

test('bad input fails before anything is downloaded', async () => {
  for (const [words, stdin, message] of [
    [['ask'], 'x', 'give at least one question'],
    [['ask', QUESTION], undefined, 'give the text to judge'],
    [['ask', QUESTION, '--model', '2b'], 'x', '--model must be 0.8b, 4b, or 9b'],
    [['ask', QUESTION, '--questions', 'q.json'], 'x', 'not both'],
    [['ask', '--questions', '-'], 'x', 'cannot both read stdin'],
    [['ask', 'billing', '--json'], 'x', 'bad question "billing"'],
    [['ask', QUESTION, '--nope'], 'x', 'unknown option: --nope'],
    [['tell'], 'x', 'unknown command: tell'],
  ]) {
    await withWorld({ hub, stdin }, async (world) => {
      const r = await ask(world, kevLibrary(), ...words);
      is([r.exitCode, r.stdout, world.requests], [1, '', []], words.join(' '));
      ok(r.stderr.startsWith('kev: ') && r.stderr.includes(message), r.stderr);
    });
  }
});
