const DEVICE = '/dev/embedder';
const CHUNK = 65536;

class UsbError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'UsbError';
    this.code = code;
  }
}

function explain(error, kind) {
  const text = String(error?.message ?? error);
  if (error?.code === 'ENOENT')
    return new UsbError(`${kind} needs SLICC 7: this system has no ${DEVICE}`, 'ENOENT');
  if (error?.code === 'ENOTSUP' || error?.code === 'EOPNOTSUPP')
    return new UsbError(
      `SLICC's page does not answer ${kind}: open SLICC in Chrome, Edge or Opera on a desktop`,
      'ENOTSUP'
    );
  if (error?.code === 'EACCES')
    return new UsbError(
      `${kind} was refused: writing to a USB device needs root (run it as \`sudo adb …\`), and USB devices must be on in SLICC's settings`,
      'EACCES'
    );
  if (error?.code === 'EBUSY')
    return new UsbError(`the device is claimed by another program or tab (${kind})`, 'EBUSY');
  return new UsbError(`${kind}: ${text}`, error?.code);
}

function createUsb(fs, spawn) {
  async function start(kind, options = {}, body) {
    let file;
    try {
      file = await fs.promises.open(DEVICE, 'r+');
      const header = Buffer.from(`${JSON.stringify({ kind, ...options })}\n`);
      for (const part of body?.length ? [header, body] : [header])
        for (let at = 0; at < part.length; ) {
          const { bytesWritten } = await file.write(part, at, part.length - at, null);
          at += bytesWritten;
        }
      return file;
    } catch (error) {
      await file?.close().catch(() => {});
      throw explain(error, kind);
    }
  }

  async function ask(kind, options, body) {
    const file = await start(kind, options, body);
    try {
      const parts = [];
      for (;;) {
        const buffer = Buffer.alloc(CHUNK);
        const { bytesRead } = await file.read(buffer, 0, CHUNK, null);
        if (!bytesRead) break;
        parts.push(buffer.subarray(0, bytesRead));
      }
      return Buffer.concat(parts);
    } catch (error) {
      throw explain(error, kind);
    } finally {
      await file.close().catch(() => {});
    }
  }

  function follow(handle, endpoint, length) {
    const args = ['transfer-in', handle, String(endpoint), String(length), '--raw', '--follow'];
    const child = spawn('usb', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    let ended = null;
    let wake = () => {};
    const end = (error) => {
      ended ??= error;
      wake();
    };
    child.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      wake();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => end(new UsbError(`usb: ${error.message}`, error.code)));
    child.on('close', () =>
      end(new UsbError(stderr.trim() || 'the phone closed the connection', 'EIO'))
    );
    return {
      async read() {
        while (!chunks.length && !ended)
          await new Promise((resolve) => {
            wake = resolve;
          });
        if (!chunks.length) throw ended;
        return chunks.shift();
      },
      async close() {
        if (ended) return;
        const gone = new Promise((resolve) => child.on('close', resolve));
        child.kill('SIGTERM');
        await gone;
      },
    };
  }

  return {
    list: async () => JSON.parse((await ask('usb.list')).toString('utf8')),
    open: (handle) => ask('usb.open', { handle }),
    close: (handle) => ask('usb.close', { handle }),
    reset: (handle) => ask('usb.reset', { handle }),
    claim: (handle, iface) => ask('usb.claim', { handle, interface: iface }),
    release: (handle, iface) => ask('usb.release', { handle, interface: iface }),
    write: (handle, endpoint, bytes) => ask('usb.transfer.out', { handle, endpoint }, bytes),
    follow,
  };
}

module.exports = { createUsb, explain, UsbError };
