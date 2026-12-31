const A_CNXN = 0x4e584e43;
const A_AUTH = 0x48545541;
const A_OPEN = 0x4e45504f;
const A_OKAY = 0x59414b4f;
const A_CLSE = 0x45534c43;
const A_WRTE = 0x45545257;
const AUTH_TOKEN = 1;
const AUTH_SIGNATURE = 2;
const A_VERSION = 0x01000001;
const MAX_PAYLOAD = 256 * 1024;
const MAX_AUTH_ATTEMPTS = 3;
const ADB_CLASS = 0xff;
const ADB_SUBCLASS = 0x42;
const ADB_PROTOCOL = 0x01;
const SHELL_STDOUT = 1;
const SHELL_STDERR = 2;
const SHELL_EXIT = 3;
const SHA1_DIGEST_INFO = Buffer.from('3021300906052b0e03021a05000414', 'hex');

const NAMES = {
  [A_CNXN]: 'CNXN',
  [A_AUTH]: 'AUTH',
  [A_OPEN]: 'OPEN',
  [A_OKAY]: 'OKAY',
  [A_CLSE]: 'CLSE',
  [A_WRTE]: 'WRTE',
};
const nameOf = (cmd) => NAMES[cmd] ?? `0x${cmd.toString(16)}`;

const DER_INTEGER = 0x02;
const DER_OCTETS = 0x04;
const DER_SEQUENCE = 0x30;

function readDer(bytes) {
  const items = [];
  for (let at = 0; at < bytes.length; ) {
    const tag = bytes[at];
    let size = bytes[at + 1];
    at += 2;
    if (size > 0x7f) {
      const digits = size & 0x7f;
      size = 0;
      for (let i = 0; i < digits; i++) size = size * 256 + bytes[at + i];
      at += digits;
    }
    if (size === undefined || at + size > bytes.length) throw new Error('truncated key');
    items.push({ tag, value: bytes.subarray(at, at + size) });
    at += size;
  }
  return items;
}

function parseRsaPrivateKey(pem) {
  const body = /-----BEGIN (?:RSA )?PRIVATE KEY-----([\s\S]+?)-----END/.exec(pem)?.[1];
  if (!body) throw new Error('no unencrypted PEM private key in it');
  let [outer] = readDer(Buffer.from(body, 'base64'));
  let parts = outer?.tag === DER_SEQUENCE ? readDer(outer.value) : [];
  if (parts[1]?.tag === DER_SEQUENCE && parts[2]?.tag === DER_OCTETS) {
    [outer] = readDer(parts[2].value);
    parts = outer?.tag === DER_SEQUENCE ? readDer(outer.value) : [];
  }
  const numbers = parts.slice(0, 9);
  if (numbers.length < 9 || numbers.some(({ tag }) => tag !== DER_INTEGER))
    throw new Error('not an RSA key');
  const int = ({ value }) => BigInt(`0x${value.toString('hex')}`);
  return { n: int(numbers[1]), d: int(numbers[3]) };
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  let square = base % modulus;
  for (let left = exponent; left > 0n; left >>= 1n) {
    if (left & 1n) result = (result * square) % modulus;
    square = (square * square) % modulus;
  }
  return result;
}

function signToken(token, key) {
  const size = (key.n.toString(16).length + 1) >> 1;
  const tail = Buffer.concat([SHA1_DIGEST_INFO, token]);
  if (size < tail.length + 11) throw new Error('RSA key too small for an ADB signature');
  const block = Buffer.concat([
    Buffer.from([0, 1]),
    Buffer.alloc(size - tail.length - 3, 0xff),
    Buffer.from([0]),
    tail,
  ]);
  const signed = modPow(BigInt(`0x${block.toString('hex')}`), key.d, key.n);
  return Buffer.from(signed.toString(16).padStart(size * 2, '0'), 'hex');
}

function findAdbInterface(device) {
  for (const iface of device.interfaces ?? [])
    for (const alt of iface.alternates ?? []) {
      if (
        alt.interfaceClass !== ADB_CLASS ||
        alt.interfaceSubclass !== ADB_SUBCLASS ||
        alt.interfaceProtocol !== ADB_PROTOCOL
      )
        continue;
      const bulk = (direction) =>
        alt.endpoints?.find((ep) => ep.direction === direction && ep.type === 'bulk');
      const input = bulk('in');
      const output = bulk('out');
      if (input && output)
        return {
          interfaceNumber: iface.interfaceNumber,
          epIn: input.endpointNumber,
          epOut: output.endpointNumber,
        };
    }
  return null;
}

function frame(cmd, arg0, arg1, payload = Buffer.alloc(0)) {
  const out = Buffer.alloc(24 + payload.length);
  let sum = 0;
  for (const byte of payload) sum = (sum + byte) >>> 0;
  out.writeUInt32LE(cmd, 0);
  out.writeUInt32LE(arg0 >>> 0, 4);
  out.writeUInt32LE(arg1 >>> 0, 8);
  out.writeUInt32LE(payload.length, 12);
  out.writeUInt32LE(sum, 16);
  out.writeUInt32LE((cmd ^ 0xffffffff) >>> 0, 20);
  payload.copy(out, 24);
  return out;
}

class Transport {
  constructor(usb, device, iface, { timeoutMs = 10_000, reset = true, warn = () => {} } = {}) {
    Object.assign(this, { usb, device, iface, timeoutMs, reset, warn });
    this.pending = Buffer.alloc(0);
    this.maxPayload = MAX_PAYLOAD;
    this.nextId = 0;
    this.streams = new Map();
    this.reading = false;
    this.opened = false;
    this.claimed = false;
  }

  async open() {
    const { usb, device, iface } = this;
    if (!device.opened) await usb.open(device.handle);
    this.opened = true;
    if (this.reset)
      await usb
        .reset(device.handle)
        .catch((error) =>
          error.code === 'EACCES'
            ? Promise.reject(error)
            : this.warn(
                `USB reset failed, so stale frames may confuse the handshake: ${error.message}`
              )
        );
    await usb.claim(device.handle, iface.interfaceNumber);
    this.claimed = true;
    this.input = usb.follow(device.handle, iface.epIn, MAX_PAYLOAD);
  }

  async close() {
    await this.input?.close();
    if (this.claimed)
      await this.usb.release(this.device.handle, this.iface.interfaceNumber).catch(() => {});
    if (this.opened) await this.usb.close(this.device.handle).catch(() => {});
    this.claimed = false;
    this.opened = false;
  }

  async bounded(promise, what, ms = this.timeoutMs) {
    if (!ms) return promise;
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    });
    try {
      return await Promise.race([promise, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  send(cmd, arg0, arg1, payload) {
    return this.bounded(
      this.usb.write(this.device.handle, this.iface.epOut, frame(cmd, arg0, arg1, payload)),
      `write ${nameOf(cmd)}`
    );
  }

  async take(size, ms) {
    const parts = [this.pending];
    let have = this.pending.length;
    while (have < size) {
      const chunk = await this.bounded(this.input.read(), 'read', ms);
      parts.push(chunk);
      have += chunk.length;
    }
    const all = parts.length === 1 ? parts[0] : Buffer.concat(parts);
    this.pending = all.subarray(size);
    return all.subarray(0, size);
  }

  async receive(ms = this.timeoutMs) {
    const head = await this.take(24, ms);
    const cmd = head.readUInt32LE(0);
    const magic = head.readUInt32LE(20);
    if (magic !== (cmd ^ 0xffffffff) >>> 0)
      throw new Error(
        `corrupt ADB header (cmd=0x${cmd.toString(16)} magic=0x${magic.toString(16)})`
      );
    const length = head.readUInt32LE(12);
    return {
      cmd,
      arg0: head.readUInt32LE(4),
      arg1: head.readUInt32LE(8),
      data: length ? await this.take(length, ms) : Buffer.alloc(0),
    };
  }

  async handshake(key) {
    await this.send(
      A_CNXN,
      A_VERSION,
      MAX_PAYLOAD,
      Buffer.from('host::features=shell_v2,cmd,exec\0')
    );
    for (let attempts = 0; ; ) {
      const message = await this.receive();
      if (message.cmd === A_CNXN) {
        if (message.arg1) this.maxPayload = message.arg1;
        return message.data.toString('utf8').replace(/\0+$/, '');
      }
      if (message.cmd === A_AUTH && message.arg0 === AUTH_TOKEN) {
        attempts += 1;
        if (attempts > MAX_AUTH_ATTEMPTS)
          throw new Error(
            `authentication did not complete after ${attempts} AUTH TOKEN frames.\n` +
              '  Either the device does not trust this key, or the USB transport still holds\n' +
              '  frames of a session that was killed; running the command again clears those.\n' +
              "  Use a key the device already trusts with --key (the host's ~/.android/adbkey).\n" +
              '  This client cannot enrol a new key, so the phone will not ask you to approve one.'
          );
        await this.send(A_AUTH, AUTH_SIGNATURE, 0, signToken(message.data, key));
      } else if (message.cmd === A_WRTE) await this.send(A_OKAY, message.arg1 || 1, message.arg0);
      else if (message.cmd === A_CLSE) await this.send(A_CLSE, message.arg1 || 1, message.arg0);
      else if (message.cmd !== A_OKAY)
        throw new Error(`unexpected ${nameOf(message.cmd)} during connect`);
    }
  }

  async dispatch() {
    if (this.reading) return;
    this.reading = true;
    try {
      while (this.streams.size) {
        const patient = [...this.streams.values()].some((stream) => stream.patient);
        const message = await this.receive(patient ? 0 : this.timeoutMs);
        const stream = this.streams.get(message.arg1);
        if (stream) await stream.handle(message);
        else if (message.cmd === A_WRTE) await this.send(A_OKAY, message.arg1, message.arg0);
      }
    } catch (error) {
      for (const stream of [...this.streams.values()]) stream.finish(error);
    } finally {
      this.reading = false;
    }
  }

  stream(service, onData, { patient = false } = {}) {
    this.nextId += 1;
    const id = this.nextId;
    let remote = 0;
    let settle;
    const done = new Promise((resolve, reject) => {
      settle = (error) => (error ? reject(error) : resolve());
    });
    const finish = (error) => {
      this.streams.delete(id);
      settle(error);
    };
    const handle = async (message) => {
      if (message.cmd === A_OKAY) remote ||= message.arg0;
      else if (message.cmd === A_WRTE) {
        onData(message.data);
        await this.send(A_OKAY, id, message.arg0);
      } else if (message.cmd === A_CLSE) {
        if (!remote) return finish(new Error(`the device refused the service "${service}"`));
        await this.send(A_CLSE, id, message.arg0);
        finish();
      } else throw new Error(`unexpected ${nameOf(message.cmd)} on stream "${service}"`);
    };
    this.streams.set(id, { patient, handle, finish });
    this.send(A_OPEN, id, 0, Buffer.from(`${service}\0`)).then(() => this.dispatch(), finish);
    return done;
  }

  async service(name) {
    const chunks = [];
    await this.stream(name, (data) => chunks.push(Buffer.from(data)));
    return Buffer.concat(chunks);
  }

  async run(features, command) {
    if (features.has('shell_v2')) return parseShell(await this.service(`shell,v2,raw:${command}`));
    return {
      stdout: await this.service(`exec:${command}`),
      stderr: Buffer.alloc(0),
      exitCode: null,
    };
  }
}

function parseShell(bytes) {
  const out = [];
  const err = [];
  let exitCode = null;
  for (let at = 0; at + 5 <= bytes.length; ) {
    const id = bytes[at];
    const length = bytes.readUInt32LE(at + 1);
    if (at + 5 + length > bytes.length) break;
    const payload = bytes.subarray(at + 5, at + 5 + length);
    if (id === SHELL_STDOUT) out.push(payload);
    else if (id === SHELL_STDERR) err.push(payload);
    else if (id === SHELL_EXIT && length) exitCode = payload[0];
    at += 5 + length;
  }
  return { stdout: Buffer.concat(out), stderr: Buffer.concat(err), exitCode };
}

function parseBanner(banner) {
  const [state, , rest = ''] = banner.split(':');
  const properties = {};
  for (const pair of rest.split(';')) {
    const eq = pair.indexOf('=');
    if (eq > 0) properties[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  const features = new Set((properties.features ?? '').split(',').filter(Boolean));
  return { state, properties, features };
}

module.exports = {
  A_AUTH,
  A_CLSE,
  A_CNXN,
  A_OKAY,
  A_OPEN,
  A_WRTE,
  AUTH_SIGNATURE,
  AUTH_TOKEN,
  Transport,
  findAdbInterface,
  frame,
  parseBanner,
  parseRsaPrivateKey,
  parseShell,
  signToken,
};
