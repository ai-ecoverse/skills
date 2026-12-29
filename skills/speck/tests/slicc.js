import { nodeFs } from './node-fs.js';
import { page } from './page.js';
import { run } from './run.js';

const NO_TAB = 'slicc: refused: this command has no active session for that target.';

export function slicc({ crontab = null, files = {}, agent = 'slicc' } = {}) {
  const world = {
    crontab,
    licks: [],
    fail: {},
    spawned: [],
    tabs: { T1: page() },
    fs: nodeFs(files),
  };
  const done = (stdout = '', stderr = '', exitCode = 0) => ({ stdout, stderr, exitCode });
  const commands = {
    agent: ([verb, ...rest]) => {
      if (agent === 'none') return done('', 'agent: command not found', 127);
      if (agent === 'other') return done('Usage: agent [options] [prompt]');
      if (verb === '--help') return done('agent send <target> --lick=<cron|webhook>');
      if (world.fail.agent) return done('', world.fail.agent, 1);
      world.licks.push({ to: rest.slice(0, -1), event: JSON.parse(rest.at(-1)) });
      return done();
    },
    crontab: ([flag], input) => {
      if (world.fail.crontab) return done('', world.fail.crontab, 1);
      if (flag === '-') world.crontab = input;
      else if (world.crontab === null) return done('', 'no crontab for tester', 1);
      return done(flag === '-l' ? world.crontab : '');
    },
    'playwright-cli': () =>
      done(
        Object.keys(world.tabs)
          .map((id, i) => `${i + 1}: [${id}] http://127.0.0.1/ "Page"`)
          .join('\n')
      ),
  };
  const exec = {
    spawn: async ([name, ...args]) => commands[name](args),
    start: ([name, ...args]) => {
      const chunks = [];
      let finish;
      const ended = new Promise((resolve) => {
        finish = resolve;
      });
      return {
        stdin: {
          write: (chunk) => chunks.push(chunk),
          end: () => finish(commands[name](args, chunks.join(''))),
        },
        done: ended,
      };
    },
  };
  const browser = {
    eval: async (tab, source) => {
      if (!world.tabs[tab]) throw new Error(NO_TAB);
      return structuredClone(world.tabs[tab].eval(source));
    },
  };
  const child = { on: () => child, unref: () => child };
  const spawn = (...args) => {
    world.spawned.push(args);
    return child;
  };
  world.speck = (...words) =>
    run('speck.jsh', words, {
      modules: {
        fs: world.fs,
        child_process: { spawn },
        'sliccy:exec': exec,
        'sliccy:browser': browser,
      },
    });
  return world;
}
