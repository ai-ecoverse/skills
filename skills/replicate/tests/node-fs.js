function cbError() {
  return Object.assign(
    new TypeError('The "cb" argument must be of type function. Received undefined'),
    {
      code: 'ERR_INVALID_ARG_TYPE',
    }
  );
}

function enoent(syscall, p) {
  return Object.assign(new Error(`ENOENT: no such file or directory, ${syscall} '${p}'`), {
    code: 'ENOENT',
  });
}

function bytesOf(v) {
  return typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v);
}

export function nodeFs(files = {}) {
  const vfs = {};
  const modes = {};
  const ops = [];
  let temps = 0;
  for (const [k, v] of Object.entries(files)) vfs[k] = bytesOf(v);
  const modeOf = (o) => (o && typeof o === 'object' && typeof o.mode === 'number' ? o.mode : null);
  const isDir = (p) => Object.keys(vfs).some((k) => k.startsWith(`${p.replace(/\/$/, '')}/`));
  const callbackOnly = (...a) => {
    if (typeof a[a.length - 1] !== 'function') throw cbError();
    throw new Error('callback forms are not implemented in this fake');
  };
  const text = (b, enc) => (enc ? new TextDecoder().decode(b) : Buffer.from(b));
  const encOf = (o) => (typeof o === 'string' ? o : o && o.encoding) || null;
  const stat = (p) => {
    if (p in vfs)
      return { isFile: () => true, isDirectory: () => false, size: vfs[p].length, mtimeMs: 0 };
    if (isDir(p)) return { isFile: () => false, isDirectory: () => true, size: 0, mtimeMs: 0 };
    throw enoent('stat', p);
  };
  const readdir = (d) => {
    const base = d.replace(/\/$/, '');
    const names = new Set(
      Object.keys(vfs)
        .filter((k) => k.startsWith(`${base}/`))
        .map((k) => k.slice(base.length + 1).split('/')[0])
    );
    if (!names.size) throw enoent('scandir', d);
    return [...names].sort();
  };
  const rm = (p, o = {}) => {
    if (p in vfs) {
      delete vfs[p];
      delete modes[p];
      return;
    }
    if (isDir(p)) {
      if (!o.recursive) throw Object.assign(new Error(`EISDIR: ${p}`), { code: 'ERR_FS_EISDIR' });
      for (const k of Object.keys(vfs)) if (k.startsWith(`${p}/`)) delete vfs[k];
      return;
    }
    if (!o.force) throw enoent('rm', p);
  };
  return {
    files: vfs,
    modes,
    ops,
    text: (p) => (p in vfs ? new TextDecoder().decode(vfs[p]) : undefined),
    readFile: callbackOnly,
    writeFile: callbackOnly,
    appendFile: callbackOnly,
    exists: callbackOnly,
    mkdir: callbackOnly,
    stat: callbackOnly,
    readdir: callbackOnly,
    rm: callbackOnly,
    unlink: callbackOnly,
    existsSync: (p) => p in vfs || isDir(p),
    readFileSync: (p, o) => {
      if (!(p in vfs)) throw enoent('open', p);
      return text(vfs[p], encOf(o));
    },
    writeFileSync: (p, d) => {
      vfs[p] = bytesOf(d);
    },
    mkdirSync: () => {},
    statSync: stat,
    readdirSync: readdir,
    rmSync: rm,
    promises: {
      readFile: async (p, o) => {
        if (!(p in vfs)) throw enoent('open', p);
        return text(vfs[p], encOf(o));
      },
      writeFile: async (p, d, o) => {
        ops.push(['writeFile', p]);
        if (o?.flag === 'wx' && p in vfs) {
          throw Object.assign(new Error(`EEXIST: file already exists, open '${p}'`), {
            code: 'EEXIST',
          });
        }
        if (!(p in vfs) && modeOf(o) !== null) modes[p] = modeOf(o);
        vfs[p] = bytesOf(d);
      },
      appendFile: async (p, d) => {
        const old = vfs[p] || new Uint8Array();
        const add = bytesOf(d);
        const both = new Uint8Array(old.length + add.length);
        both.set(old);
        both.set(add, old.length);
        vfs[p] = both;
      },
      mkdir: async (p, o) => {
        ops.push(['mkdir', p]);
        if (!(p in modes) && !isDir(p) && modeOf(o) !== null) modes[p] = modeOf(o);
      },
      mkdtemp: async (prefix) => {
        temps += 1;
        const dir = `${prefix}${String(temps).padStart(6, '0')}`;
        ops.push(['mkdtemp', dir]);
        modes[dir] = 0o700;
        return dir;
      },
      chmod: async (p, m) => {
        ops.push(['chmod', p, m]);
        if (!(p in vfs) && !isDir(p) && !(p in modes)) throw enoent('chmod', p);
        modes[p] = m;
      },
      stat: async (p) => stat(p),
      readdir: async (d) => readdir(d),
      rm: async (p, o) => {
        ops.push(['rm', p]);
        rm(p, o);
      },
      unlink: async (p) => rm(p),
      rename: async (a, b) => {
        ops.push(['rename', a, b]);
        if (!(a in vfs)) throw enoent('rename', a);
        vfs[b] = vfs[a];
        delete vfs[a];
        if (a in modes) modes[b] = modes[a];
        else delete modes[b];
        delete modes[a];
      },
    },
  };
}
