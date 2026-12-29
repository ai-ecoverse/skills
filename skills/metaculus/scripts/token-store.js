const path = require('path');

function tokenStore({ fs, os, env, skill, warn }) {
  const base = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), '.local', 'state');
  const dir = path.join(base, 'metaculus');
  const file = path.join(dir, 'auth.json');

  async function save(token) {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.promises.chmod(dir, 0o700);
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.promises.writeFile(tmp, `${JSON.stringify({ token }, null, 2)}\n`, { mode: 0o600 });
      await fs.promises.rename(tmp, file);
    } catch (e) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  async function migrate() {
    const legacy = await skill.config().catch(() => null);
    if (!legacy?.token) return undefined;
    await save(legacy.token);
    await skill
      .config({ token: null })
      .then(() => warn(`moved the API token to ${file}`))
      .catch((e) => warn(`copied the API token to ${file}, but the old copy stays: ${e.message}`));
    return legacy.token;
  }

  async function load() {
    let text;
    try {
      text = await fs.promises.readFile(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return migrate();
      throw new Error(`cannot read ${file}: ${e.message}`);
    }
    try {
      return JSON.parse(text).token || undefined;
    } catch {
      throw new Error(`${file} is not valid JSON. Delete it and run: metaculus auth <token>`);
    }
  }

  return { file, load, save };
}

module.exports = { tokenStore };
