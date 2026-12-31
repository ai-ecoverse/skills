(() => {
  const listeners = [];

  async function answered(response) {
    if (response.ok) return response;
    const text = await response.text();
    throw new Error(text || `the interview server answered ${response.status}`);
  }

  async function call(op, args = {}) {
    const response = await answered(
      await fetch(`api/${op}`, { method: 'POST', body: JSON.stringify(args) })
    );
    return response.json();
  }

  const fileUrl = (path) => `file?path=${encodeURIComponent(path)}`;
  const read = async (path) => answered(await fetch(fileUrl(path), { cache: 'no-store' }));
  const write = async (path, body) => {
    await answered(await fetch(fileUrl(path), { method: 'PUT', body }));
  };

  window.slicc = {
    readFile: async (path) => (await read(path)).text(),
    readFileBinary: async (path) => new Uint8Array(await (await read(path)).arrayBuffer()),
    writeFile: write,
    writeFileBinary: write,
    readDir: (path) => call('readDir', { path }),
    stat: (path) => call('stat', { path }),
    mkdir: (path) => call('mkdir', { path }),
    assemble: (from, to) => call('assemble', { from, to }),
    removeParts: (path) => call('removeParts', { path }),
    readConfig: () => call('readConfig'),
    getState: () => call('getState'),
    setState: (state) => call('setState', { state }),
    async lick(event) {
      await call('finished', event);
      events.close();
    },
    async xai(request) {
      const response = await answered(
        await fetch('xai', { method: 'POST', body: JSON.stringify(request) })
      );
      return request.binary ? new Uint8Array(await response.arrayBuffer()) : response.json();
    },
    on(name, listener) {
      if (name === 'update') listeners.push(listener);
    },
  };

  const events = new EventSource('events');
  events.addEventListener('message', ({ data }) => {
    for (const listener of listeners) listener(JSON.parse(data));
  });

  const dark = matchMedia('(prefers-color-scheme: dark)');
  const theme = () => document.documentElement.classList.toggle('theme-light', !dark.matches);
  dark.addEventListener('change', theme);
  theme();
})();
