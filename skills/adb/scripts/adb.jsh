#!/usr/bin/env jsh
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const cli = require('sliccy:cli');
const color = require('sliccy:color');
const { createUsb } = require('./usb.js');
const {
  Transport,
  findAdbInterface,
  parseBanner,
  parseRsaPrivateKey,
} = require('./protocol.js');

const PREFIX = { prefix: 'adb' };
const HELP = `
adb — drive an Android phone over USB from SLICC, no host adb required

USAGE
  adb devices                      List granted USB devices with an ADB interface
  sudo adb connect                 Authenticate and print the device banner
  sudo adb shell <command...>      Run a shell command on the phone
  sudo adb screencap <out.png>     Save the phone's screen as a PNG
  sudo adb pull <remote> <local>   Copy a file off the phone (binary-safe)
  sudo adb view [--no-open]        Live screen in a browser tab; click to tap

FLAGS  (before the subcommand, as with real adb: adb --serial X shell ...)
  --serial <s>   Pick a phone by serial (default: the first one)
  --key <path>   RSA private key, PEM (default: ~/.android/adbkey)
  --json         Machine-readable output
  --timeout <ms> Per-transfer timeout (default 10000)
  --no-reset     Skip the USB reset on connect

FIRST RUN
  1. usb request                   Pick the phone in the browser's chooser
  2. Put a key the phone already trusts at ~/.android/adbkey (mode 0600)
  3. sudo adb connect

NOTES
  Everything except 'devices' writes to the USB device, which needs root.
  Stop the computer's own adb server first (adb kill-server): it holds the
  same USB interface.
`.trim();

const BOOLEAN_FLAGS = new Set(['json', 'no-reset', 'help']);
const VALUE_FLAGS = new Set(['serial', 'key', 'timeout']);

function parseInvocation(argv) {
  const flags = {};
  let i = 0;
  for (; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (!token.startsWith('--')) break;
    const eq = token.indexOf('=');
    const name = eq > 0 ? token.slice(2, eq) : token.slice(2);
    if (VALUE_FLAGS.has(name)) {
      flags[name] = eq > 0 ? token.slice(eq + 1) : argv[++i];
      if (!flags[name]) cli.die(`--${name} needs a value`, PREFIX);
    } else if (BOOLEAN_FLAGS.has(name) && eq < 0) flags[name] = true;
    else cli.die(`unknown flag ${token}\nRun 'adb --help' for usage.`, PREFIX);
  }
  if (flags.timeout !== undefined && !/^[1-9]\d*$/.test(flags.timeout))
    cli.die('--timeout must be a positive number of milliseconds', PREFIX);
  return { flags, subcommand: argv[i] ?? '', tail: argv.slice(i + 1) };
}

const usb = createUsb(fs, require('child_process').spawn);

async function describe(device) {
  let iface = findAdbInterface(device);
  if (iface || device.opened || device.interfaces?.length) return { device, iface };
  try {
    await usb.open(device.handle);
    const opened = (await usb.list()).find((each) => each.handle === device.handle);
    iface = opened ? findAdbInterface(opened) : null;
  } catch {
    iface = null;
  } finally {
    await usb.close(device.handle).catch(() => {});
  }
  return { device, iface };
}

async function granted() {
  const found = [];
  for (const device of await usb.list()) found.push(await describe(device));
  return found;
}

async function pickDevice(flags) {
  const phones = (await granted()).filter(({ iface }) => iface);
  if (!phones.length)
    cli.die(
      'no granted USB device has an ADB interface.\n' +
        '  Run `usb request` and pick the phone, and turn on USB debugging in its developer options.',
      PREFIX
    );
  if (!flags.serial) return phones[0];
  const phone = phones.find(({ device }) => device.serialNumber === flags.serial);
  if (!phone) cli.die(`no phone with serial ${flags.serial} (see adb devices)`, PREFIX);
  return phone;
}

function keyPath(flags) {
  if (flags.key) return flags.key;
  const homes = [os.homedir()];
  const { SUDO_USER: user } = process.env;
  if (user && /^[a-z_][a-z0-9_-]*$/.test(user)) homes.unshift(`/home/${user}`);
  const paths = homes.map((home) => path.join(home, '.android', 'adbkey'));
  return paths.find((each) => fs.existsSync(each)) ?? paths[0];
}

async function loadKey(flags) {
  const file = keyPath(flags);
  let pem;
  try {
    pem = await fs.promises.readFile(file, 'utf8');
  } catch (error) {
    cli.die(
      `cannot read the private key ${file} (${error.code ?? error.message})\n` +
        "  Copy a key the phone already trusts there (a computer's ~/.android/adbkey), or pass --key <path>.",
      PREFIX
    );
  }
  try {
    return parseRsaPrivateKey(pem);
  } catch (error) {
    cli.die(`${file} is not a usable RSA private key: ${error.message}`, PREFIX);
  }
}

async function withPhone(flags, work) {
  const { device, iface } = await pickDevice(flags);
  const key = await loadKey(flags);
  const transport = new Transport(usb, device, iface, {
    timeoutMs: Number(flags.timeout ?? 10_000),
    reset: !flags['no-reset'],
    warn: (text) => cli.warn(text, PREFIX),
  });
  let stopping = false;
  const stop = (code) => async () => {
    if (stopping) return;
    stopping = true;
    await transport.close();
    process.exit(code);
  };
  process.on('SIGINT', stop(130));
  process.on('SIGTERM', stop(143));
  try {
    await transport.open();
    const banner = await transport.handshake(key);
    return await work(transport, { banner, device, ...parseBanner(banner) });
  } finally {
    await transport.close();
  }
}

async function cmdDevices(flags) {
  const all = await granted();
  const phones = all.filter(({ iface }) => iface);
  if (flags.json) {
    cli.out(
      phones.map(({ device, iface }) => ({
        serial: device.serialNumber,
        product: device.productName,
        manufacturer: device.manufacturerName,
        vendorId: device.vendorId,
        productId: device.productId,
        handle: device.handle,
        interface: iface.interfaceNumber,
      }))
    );
    return;
  }
  if (!phones.length) console.log(color.dim('  No granted USB device has an ADB interface.'));
  for (const { device, iface } of phones)
    console.log(
      `  ${color.cyan(color.bold(device.productName || 'device'))}  ` +
        color.dim(
          `serial:${device.serialNumber}  handle:${device.handle}  iface:${iface.interfaceNumber}`
        )
    );
  const others = all.length - phones.length;
  if (others)
    console.log(color.dim(`  (${others} other granted USB device(s): busy, or not an Android device)`));
}

async function cmdConnect(flags) {
  const { banner, device, state, properties } = await withPhone(flags, async (_, phone) => phone);
  if (flags.json) {
    cli.out({ serial: device.serialNumber, state, banner, properties });
    return;
  }
  const model = properties['ro.product.model'] || device.productName || 'device';
  console.log(`  ${color.green('✓')} connected to ${color.cyan(color.bold(model))}`);
  console.log(`  ${color.dim(`serial:${device.serialNumber}  state:${state}`)}`);
}

async function cmdShell(flags, tail) {
  const command = tail.join(' ').trim();
  if (!command) cli.die('usage: adb shell <command...>', PREFIX);
  const result = await withPhone(flags, (transport, { features }) =>
    transport.run(features, command)
  );
  if (flags.json)
    cli.out({
      command,
      stdout: result.stdout.toString('utf8'),
      stderr: result.stderr.toString('utf8'),
      exitCode: result.exitCode,
    });
  else {
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
  }
  process.exitCode = result.exitCode ?? 0;
}

function failed(result) {
  return result.exitCode
    ? result.stderr.toString('utf8').trim() || `exit ${result.exitCode}`
    : null;
}

async function cmdScreencap(flags, [out]) {
  if (!out) cli.die('usage: adb screencap <out.png>', PREFIX);
  const result = await withPhone(flags, (transport, { features }) =>
    transport.run(features, 'screencap -p')
  );
  const problem = failed(result);
  if (problem) cli.die(`screencap failed on the phone: ${problem}`, PREFIX);
  const bytes = result.stdout;
  if (bytes.subarray(0, 4).toString('hex') !== '89504e47')
    cli.die(`the phone did not return a PNG (${bytes.length} bytes)`, PREFIX);
  await fs.promises.writeFile(out, bytes);
  if (flags.json) cli.out({ path: out, bytes: bytes.length });
  else console.log(`  ${color.green('✓')} wrote ${color.cyan(out)} ${color.dim(`(${bytes.length} bytes)`)}`);
}

const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

async function cmdPull(flags, [remote, local]) {
  if (!remote || !local) cli.die('usage: adb pull <remote> <local>', PREFIX);
  const result = await withPhone(flags, (transport, { features }) => {
    if (!features.has('shell_v2'))
      throw new Error(
        `this phone has no shell_v2, so a failed read would look like a file; ${local} is unchanged`
      );
    return transport.run(features, `cat ${shellQuote(remote)}`);
  });
  const problem = failed(result);
  if (problem) cli.die(`could not read ${remote} on the phone: ${problem}`, PREFIX);
  await fs.promises.writeFile(local, result.stdout);
  if (flags.json) cli.out({ remote, local, bytes: result.stdout.length });
  else
    console.log(
      `  ${color.green('✓')} pulled ${color.cyan(remote)} → ${color.cyan(local)} ${color.dim(`(${result.stdout.length} bytes)`)}`
    );
}

const pageUrl = (port) =>
  (process.env.SLICC_PAGE_LOOPBACK_URL || 'http://{port}.kernel.localhost').replace(
    '{port}',
    String(port)
  );

async function cmdView(flags, tail) {
  const unknown = tail.filter((word) => word !== '--no-open');
  if (unknown.length) cli.die('usage: adb view [--no-open]', PREFIX);
  const http = require('http');
  const exec = require('sliccy:exec');
  const { createView, screenSize } = require('./view.js');
  await withPhone(flags, async (transport, { device, features, properties }) => {
    const size = await transport.run(features, 'wm size');
    const info = {
      model: properties['ro.product.model'] || device.productName || 'Android phone',
      ...screenSize(size.stdout.toString('utf8')),
    };
    const token = crypto.randomBytes(16).toString('hex');
    const view = createView({
      transport,
      features,
      info,
      token,
      readAsset: (name) => fs.promises.readFile(path.join(__dirname, '..', 'assets', name)),
    });
    const server = http.createServer(view.handle);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const url = `${pageUrl(server.address().port)}/${token}/`;
    if (flags.json) cli.out({ url, ...info });
    else console.log(`  ${color.green('✓')} ${info.model}: ${url}`);
    try {
      if (!tail.includes('--no-open')) {
        const opened = await exec.spawn(['playwright-cli', 'open', url]);
        if (opened.exitCode)
          cli.warn(`could not open the tab: ${opened.stderr.trim()}; open the URL yourself`, PREFIX);
      }
      await view.finished;
    } finally {
      server.close();
      server.closeAllConnections?.();
    }
  });
}

const COMMANDS = {
  devices: cmdDevices,
  connect: cmdConnect,
  shell: cmdShell,
  screencap: cmdScreencap,
  pull: cmdPull,
  view: cmdView,
};

const { flags, subcommand, tail } = parseInvocation(process.argv.slice(2));
const tailHelp = subcommand !== 'shell' && tail.some((word) => word === '--help' || word === '-h');
if (flags.help || tailHelp || !subcommand || subcommand === 'help') cli.help(HELP);
if (!Object.hasOwn(COMMANDS, subcommand))
  cli.die(`unknown command: ${subcommand}\nRun 'adb --help' for usage.`, PREFIX);
try {
  await COMMANDS[subcommand](flags, tail);
} catch (error) {
  cli.die(error.message, PREFIX);
}
