import { nodeFs } from './node-fs.js';
import { run } from './run.js';

export const SIGNAL_URL =
  'file:///Applications/Signal.app/Contents/Resources/app.asar/background.html';

export const CHATS = [
  {
    id: 'conv-book',
    serviceId: 'svc-book',
    name: 'Book Club',
    time: '9:41',
    preview: 'see you thursday',
    unread: 0,
    selected: false,
  },
  {
    id: 'conv-hike',
    serviceId: 'svc-hike',
    name: 'Weekend Hikers',
    time: '8:00',
    preview: 'trail is muddy',
    unread: 1,
    selected: false,
  },
];

export function signalApp({ chats = CHATS, title = 'Signal (1)', tab } = {}) {
  const found = tab === undefined ? { targetId: 'SIG-1', url: SIGNAL_URL, title: 'Signal' } : tab;
  const queries = [];
  const evals = [];
  const state = { chats };
  const browser = {
    findTab: async (query) => {
      queries.push(query);
      return found;
    },
    evalAsync: async (target, expr) => {
      evals.push({ target, expr });
      if (expr === 'document.title') return title;
      if (expr.includes('totalUnread')) {
        return JSON.stringify({
          ok: true,
          count: state.chats.length,
          totalUnread: null,
          title,
          chats: state.chats,
        });
      }
      if (expr.includes('switched')) return JSON.stringify({ ok: true, switched: false });
      throw new Error(`unexpected eval: ${expr.slice(0, 80)}`);
    },
  };
  return { browser, queries, evals, state, tab: found };
}

export function shell({ crontab = null, agentExit = 0 } = {}) {
  const calls = [];
  const installs = [];
  const box = { table: crontab };
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });
  const exec = Object.assign(
    async (cmd) => {
      calls.push(['sh', cmd]);
      return { exitCode: 127, stdout: '', stderr: 'no shell in this test' };
    },
    {
      spawn: async (argv) => {
        calls.push(argv);
        if (argv[0] === 'crontab' && argv[1] === '-l') {
          return box.table === null
            ? { exitCode: 1, stdout: '', stderr: 'no crontab for tester\n' }
            : ok(box.table);
        }
        if (argv[0] === 'agent') {
          return agentExit === 0
            ? ok()
            : {
                exitCode: agentExit,
                stdout: '',
                stderr:
                  'there is no webhook signal-watch; add ~/.slicc/webhooks/signal-watch.json\n',
              };
        }
        return { exitCode: 127, stdout: '', stderr: `${argv[0]}: not found` };
      },
      start: (argv) => {
        calls.push(argv);
        let buffered = '';
        let finish;
        const done = new Promise((resolve) => {
          finish = resolve;
        });
        return {
          stdin: {
            write: (chunk) => {
              buffered += String(chunk);
            },
            end: () => {
              if (argv[0] === 'crontab' && argv[1] === '-') {
                box.table = buffered;
                installs.push(buffered);
                finish(ok());
              } else finish({ exitCode: 127, stdout: '', stderr: `${argv[0]}: not found` });
            },
          },
          done,
          kill: async () => true,
        };
      },
    }
  );
  return { module: { exec }, calls, installs, box };
}

export function signal(words, { app = signalApp(), sh = shell(), vfs = nodeFs(), env = {} } = {}) {
  return run('scripts/signal.jsh', words, {
    modules: { 'sliccy:browser': app.browser, 'sliccy:exec': sh.module, fs: vfs },
    env,
  });
}
