import fs from 'node:fs';
import path from 'node:path';
import test, { is } from 'tst';
import { readScript } from './script.js';

// fluffyjaws finds its own files relative to where it is installed (__dirname),
// not at a literal /workspace/skills path, so the host jsh can run it from
// anywhere (ai-ecoverse/skills#491). This evaluates the shipped definitions
// with the script installed at /opt/skills/fluffyjaws/scripts.
const SOURCE = readScript(path.join(process.cwd(), 'scripts/fj.jsh'));
const INSTALLED = '/opt/skills/fluffyjaws/scripts';

// The top-level `const` lines named, evaluated in file order with __dirname set.
function consts(names) {
  const lines = SOURCE.split('\n').filter((l) =>
    names.some((n) => new RegExp(`^const ${n} = `).test(l))
  );
  return new Function('__dirname', `${lines.join('\n')}\nreturn { ${names.join(', ')} };`)(
    INSTALLED
  );
}

test('the skill’s own files live under its install directory', () => {
  is(consts(['SKILL_ROOT', 'JSH', 'STATE_DIR', 'MCP_SESSION_FILE']), {
    SKILL_ROOT: '/opt/skills/fluffyjaws',
    JSH: false,
    STATE_DIR: '/opt/skills/fluffyjaws',
    MCP_SESSION_FILE: '/opt/skills/fluffyjaws/.mcp-session',
  });
});
