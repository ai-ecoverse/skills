import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const P = require('../scripts/protocol.js');

const adbAlternate = {
  interfaceClass: 0xff,
  interfaceSubclass: 0x42,
  interfaceProtocol: 1,
  endpoints: [
    { endpointNumber: 1, direction: 'in', type: 'bulk' },
    { endpointNumber: 2, direction: 'out', type: 'bulk' },
  ],
};

const failure = (code, message) => Object.assign(new Error(message), { code });

export async function newKey() {
  const algorithm = {
    name: 'RSASSA-PKCS1-v1_5',
    hash: 'SHA-1',
    modulusLength: 2048,
    publicExponent: Uint8Array.from([1, 0, 1]),
  };
  const { privateKey } = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
  const { n } = await crypto.subtle.exportKey('jwk', privateKey);
  return {
    pem: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`,
    modulus: BigInt(`0x${Buffer.from(n, 'base64url').toString('hex')}`),
  };
}
let known = null;

function trusts({ modulus }, token, signature) {
  let value = 1n;
  let square = BigInt(`0x${signature.toString('hex')}`) % modulus;
  for (let left = 65537n; left; left >>= 1n) {
    if (left & 1n) value = (value * square) % modulus;
    square = (square * square) % modulus;
  }
  const digest = `003021300906052b0e03021a05000414${token.toString('hex')}`;
  return value.toString(16) === `1${'f'.repeat(508 - digest.length)}${digest}`;
}

function shell(id, bytes) {
  const head = Buffer.alloc(5);
  head[0] = id;
  head.writeUInt32LE(bytes.length, 1);
  return Buffer.concat([head, bytes]);
}

export async function createPhone({
  commands = {},
  root = true,
  features = 'shell_v2,cmd',
  resetFails = false,
  devices,
  piece = 1000,
  silent = false,
} = {}) {
  known ??= newKey();
  const trusted = await known;
  const calls = [];
  const seen = { commands: [], auth: [], acks: 0 };
  let reader = null;
  let input = Buffer.alloc(0);
  let token;
  let remote = 40;
  const push = (bytes) => {
    for (let at = 0; at < bytes.length; at += piece)
      reader.stdout.emit('data', bytes.subarray(at, at + piece));
  };
  const reply = (...args) => push(P.frame(...args));
  const challenge = () => {
    token = Buffer.from(crypto.getRandomValues(new Uint8Array(20)));
    reply(P.A_AUTH, P.AUTH_TOKEN, 0, token);
  };
  const serve = (service, local) => {
    remote += 1;
    seen.commands.push(service);
    reply(P.A_OKAY, remote, local);
    const name = service.replace(/^shell,v2,raw:|^exec:/, '');
    const known = commands[name] ?? { err: `${name}: not found\n`, code: 127 };
    const { out = '', err = '', code = 0 } = known;
    const parts = service.startsWith('shell,v2,raw:')
      ? [shell(1, Buffer.from(out)), shell(2, Buffer.from(err)), shell(3, Buffer.from([code]))]
      : [Buffer.from(out)];
    for (const part of parts) reply(P.A_WRTE, remote, local, part);
    reply(P.A_CLSE, remote, local);
  };
  const handle = (cmd, arg0, data) => {
    if (cmd === P.A_CNXN) challenge();
    else if (cmd === P.A_AUTH) {
      seen.auth.push(trusts(trusted, token, data));
      if (!seen.auth.at(-1)) challenge();
      else
        reply(
          P.A_CNXN,
          0x01000001,
          262144,
          Buffer.from(`device::ro.product.model=Test Phone;features=${features}\0`)
        );
    } else if (cmd === P.A_OKAY) seen.acks += 1;
    else if (cmd === P.A_OPEN) serve(data.toString('utf8').replace(/\0$/, ''), arg0);
  };
  const receive = (bytes) => {
    input = Buffer.concat([input, bytes]);
    while (input.length >= 24 && input.length >= 24 + input.readUInt32LE(12)) {
      const size = 24 + input.readUInt32LE(12);
      const message = input.subarray(0, size);
      input = input.subarray(size);
      handle(message.readUInt32LE(0), message.readUInt32LE(4), message.subarray(24));
    }
  };
  const needsRoot = (kind) => {
    if (!root) throw failure('EACCES', `${kind} is not allowed for this user`);
  };
  const listed = devices ?? [
    {
      handle: 'usb1',
      vendorId: 0x18d1,
      productId: 0x4ee7,
      productName: 'Phone',
      serialNumber: 'S1',
      opened: false,
      interfaces: [{ interfaceNumber: 3, alternates: [adbAlternate] }],
    },
  ];
  const answers = {
    'usb.list': () => JSON.stringify(listed),
    'usb.open': () => '',
    'usb.close': () => '',
    'usb.claim': () => '',
    'usb.release': () => '',
    'usb.reset': () => {
      needsRoot('usb.reset');
      if (resetFails) throw failure('EIO', 'reset failed');
      return '';
    },
    'usb.transfer.out': (body) => {
      needsRoot('usb.transfer.out');
      receive(body);
      return String(body.length);
    },
  };
  const open = async (file) => {
    if (file !== '/dev/embedder') throw failure('ENOENT', file);
    let written = Buffer.alloc(0);
    let answer = null;
    let request = null;
    return {
      write: async (bytes, at, length) => {
        written = Buffer.concat([written, bytes.subarray(at, at + length)]);
        return { bytesWritten: length };
      },
      read: async (target) => {
        if (!request) {
          const line = written.indexOf(10);
          request = JSON.parse(written.subarray(0, line).toString('utf8'));
          calls.push(request);
          answer = Buffer.from(answers[request.kind](written.subarray(line + 1)));
        }
        const bytesRead = answer.copy(target);
        answer = answer.subarray(bytesRead);
        return { bytesRead };
      },
      close: async () => {},
    };
  };
  const spawn = (command, args) => {
    calls.push({ kind: [command, args[0]].join(' '), args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => queueMicrotask(() => child.emit('close', 143));
    if (!silent) reader = child;
    else reader = { stdout: new EventEmitter() };
    return child;
  };
  const files = { '/home/tester/.android/adbkey': trusted.pem };
  const saved = {};
  const vfs = {
    existsSync: (file) => file in files,
    promises: {
      open,
      readFile: async (file, encoding) => {
        if (file in files) return files[file];
        if (/assets\/view\.(html|js)$/.test(file)) return fs.promises.readFile(file, encoding);
        throw failure('ENOENT', file);
      },
      writeFile: async (file, bytes) => {
        saved[file] = Buffer.from(bytes);
      },
    },
  };
  return { vfs, spawn, files, saved, calls, seen, kinds: () => calls.map(({ kind }) => kind) };
}
