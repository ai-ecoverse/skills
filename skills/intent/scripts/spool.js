const fs = require('fs');
const os = require('os');
const path = require('path');

const PREFIX = 'intent-serve-';
const BEAT = 'serve.json';
const BEAT_FRESH_MS = 8000;
const KEEP_ANSWERS_MS = 5 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024;
const REQUEST = /^[a-z0-9-]{1,40}\.json$/;

const whoami = () => ({
  uid: process.getuid(),
  gid: process.getgid(),
  groups: process.getgroups(),
});

function primaryGroup(uid, passwd = '/etc/passwd') {
  let lines = [];
  try {
    lines = fs.readFileSync(passwd, 'utf8').split('\n');
  } catch {
    return null;
  }
  const entry = lines.map((line) => line.split(':')).find((fields) => fields[2] === String(uid));
  return entry ? Number(entry[3]) : null;
}

function trusted(stat, me, groupOf = primaryGroup) {
  if (!stat.isDirectory() || stat.mode & 0o002) return false;
  if (stat.uid === me.uid) return true;
  return stat.gid !== me.gid && me.groups.includes(stat.gid) && groupOf(stat.uid) === stat.gid;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeShared(dir, name, value) {
  const part = path.join(dir, `.${name}.part`);
  fs.rmSync(part, { force: true });
  fs.writeFileSync(part, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  fs.chmodSync(part, 0o640);
  fs.renameSync(part, path.join(dir, name));
}

function spools(me = whoami()) {
  const root = os.tmpdir();
  const found = [];
  for (const name of fs.readdirSync(root)) {
    if (!name.startsWith(PREFIX)) continue;
    const dir = path.join(root, name);
    try {
      const stat = fs.lstatSync(dir);
      if (trusted(stat, me)) found.push({ dir, mine: stat.uid === me.uid });
    } catch {}
  }
  return found.sort((a, b) => Number(b.mine) - Number(a.mine));
}

const isFresh = (dir, now = Date.now()) => {
  const beat = readJson(path.join(dir, BEAT));
  return Boolean(beat) && Math.abs(now - beat.at) <= (beat.trustMs || BEAT_FRESH_MS);
};

const findServer = () => spools().find(({ dir }) => isFresh(dir))?.dir ?? null;

function submit(dir, payload) {
  const id = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 23)}`;
  writeShared(path.join(dir, 'q'), `${id}.json`, payload);
  return id;
}

const readAnswer = (dir, id) => readJson(path.join(dir, 'a', `${id}.json`));

function claimStart(dir, keepMs, now = Date.now()) {
  const claim = path.join(dir, 'starting');
  const release = () => fs.rmSync(claim, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    if (now - fs.statSync(claim).mtimeMs > keepMs) release();
  } catch {}
  try {
    fs.mkdirSync(claim);
    return release;
  } catch {
    return null;
  }
}

function openSpool() {
  for (const { dir, mine } of spools())
    if (mine && !isFresh(dir)) fs.rmSync(dir, { recursive: true, force: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIX));
  const sub = (name, mode) => {
    fs.mkdirSync(path.join(dir, name), { mode: 0o700 });
    fs.chmodSync(path.join(dir, name), mode);
    return path.join(dir, name);
  };
  fs.chmodSync(dir, 0o2750);
  const queue = sub('q', 0o2730);
  const answers = sub('a', 0o2750);
  const work = sub('w', 0o700);

  const beat = (info) => writeShared(dir, BEAT, { at: Date.now(), ...info });

  function take(name) {
    const mine = path.join(work, name);
    try {
      fs.renameSync(path.join(queue, name), mine);
      const stat = fs.lstatSync(mine);
      return stat.isFile() && stat.size <= MAX_BYTES ? readJson(mine) : null;
    } catch {
      return null;
    } finally {
      fs.rmSync(mine, { recursive: true, force: true });
    }
  }

  const waiting = () =>
    fs
      .readdirSync(queue)
      .filter((name) => REQUEST.test(name))
      .sort();

  const answer = (name, value) => writeShared(answers, name, value);

  function prune(now = Date.now()) {
    for (const name of fs.readdirSync(answers)) {
      const file = path.join(answers, name);
      if (now - fs.lstatSync(file).mtimeMs > KEEP_ANSWERS_MS) fs.rmSync(file, { force: true });
    }
  }

  const retire = () => fs.rmSync(path.join(dir, BEAT), { force: true });

  const close = () => fs.rmSync(dir, { recursive: true, force: true });

  return { dir, beat, waiting, take, answer, prune, retire, close };
}

module.exports = { openSpool, claimStart, findServer, submit, readAnswer, trusted, primaryGroup };
