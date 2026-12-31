import crypto from 'node:crypto';
import http from 'node:http';
import test, { is, ok } from 'tst';
import { createPhone, newKey } from './phone.js';
import { run } from './run.js';

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(5000, 7)]);
const KEY = '/home/tester/.android/adbkey';
const released = ['usb.release', 'usb.close'];

const adb = (phone, words, { modules = {}, env = {} } = {}) =>
  run('scripts/adb.jsh', words, {
    modules: {
      fs: phone.vfs,
      os: { homedir: () => '/home/tester' },
      child_process: { spawn: phone.spawn },
      crypto,
      ...modules,
    },
    env,
  });

test('devices lists the granted phones without opening them', async () => {
  const phone = await createPhone();
  const r = await adb(phone, ['--json', 'devices']);
  is(r.exitCode, 0, r.stderr);
  is(JSON.parse(r.stdout), [
    {
      serial: 'S1',
      product: 'Phone',
      vendorId: 0x18d1,
      productId: 0x4ee7,
      handle: 'usb1',
      interface: 3,
    },
  ]);
  is(phone.kinds(), ['usb.list']);
});

test('shell signs the AUTH token, sends the words as they are and passes on output and status', async () => {
  const phone = await createPhone({
    commands: { 'pm list packages --user 10': { out: 'package:a\n', err: 'note\n', code: 3 } },
  });
  const r = await adb(phone, ['shell', 'pm', 'list', 'packages', '--user', '10']);
  is(r.exitCode, 3);
  is(r.stdout, 'package:a\n');
  is(r.stderr, 'note\n');
  is(phone.seen.auth, [true]);
  is(phone.seen.commands, ['shell,v2,raw:pm list packages --user 10']);
  is(phone.seen.acks, 3);
  is(phone.kinds().slice(0, 5), [
    'usb.list',
    'usb.open',
    'usb.reset',
    'usb.claim',
    'usb transfer-in',
  ]);
  is(phone.calls[4].args, ['transfer-in', 'usb1', '1', '262144', '--raw', '--follow']);
  is(phone.kinds().slice(-2), released);
});

test('an untrusted key fails with advice and releases the phone', async () => {
  const phone = await createPhone();
  phone.files['/keys/other'] = (await newKey()).pem;
  const r = await adb(phone, ['--key', '/keys/other', 'connect']);
  is(r.exitCode, 1);
  is(phone.seen.auth, [false, false, false]);
  ok(r.stderr.includes('does not trust this key'), r.stderr);
  is(phone.kinds().slice(-2), released);
});

test('without root the error says to use sudo, and the phone is closed again', async () => {
  const phone = await createPhone({ root: false });
  const r = await adb(phone, ['shell', 'id']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('run it as `sudo adb …`'), r.stderr);
  is(phone.kinds().at(-1), 'usb.close');
});

test('a failed reset only warns, and --no-reset skips it', async () => {
  const commands = { id: { out: 'uid=2000\n' } };
  const failing = await adb(await createPhone({ resetFails: true, commands }), ['shell', 'id']);
  is(failing.exitCode, 0);
  is(failing.stdout, 'uid=2000\n');
  ok(failing.stderr.includes('USB reset failed'), failing.stderr);
  const phone = await createPhone({ resetFails: true, commands });
  is((await adb(phone, ['--no-reset', 'shell', 'id'])).stderr, '');
  is(phone.kinds().includes('usb.reset'), false);
});

test('a silent phone hits --timeout instead of hanging', async () => {
  const phone = await createPhone({ silent: true });
  const r = await adb(phone, ['--timeout', '50', 'connect']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('read timed out after 50ms'), r.stderr);
  is(phone.kinds().slice(-2), released);
});

test('sudo reads the key of the user who ran it, and never another one', async () => {
  const phone = await createPhone();
  phone.files['/home/cone/.android/adbkey'] = phone.files[KEY];
  delete phone.files[KEY];
  const r = await adb(phone, ['connect'], { env: { SUDO_USER: 'cone' } });
  is(r.exitCode, 0, r.stderr);
  ok(r.stdout.includes('connected to Test Phone'));
  const other = await createPhone();
  const refused = await adb(other, ['connect'], { env: { SUDO_USER: 'cone' } });
  is(refused.exitCode, 1);
  ok(refused.stderr.includes('/home/cone/.android/adbkey (ENOENT)'), refused.stderr);
  is(other.seen.auth, []);
});

test('screencap writes the PNG bytes and refuses anything else', async () => {
  const phone = await createPhone({ commands: { 'screencap -p': { out: png } } });
  const r = await adb(phone, ['screencap', '/home/tester/s.png']);
  is(r.exitCode, 0, r.stderr);
  ok(phone.saved['/home/tester/s.png'].equals(png));
  const text = await createPhone({ commands: { 'screencap -p': { out: 'no display' } } });
  is((await adb(text, ['screencap', '/home/tester/s.png'])).exitCode, 1);
  is(Object.keys(text.saved), []);
});

test('pull quotes the remote path and keeps the local file when the read fails', async () => {
  const phone = await createPhone({ commands: { "cat '/sdcard/it'\\''s.txt'": { out: 'hello' } } });
  const r = await adb(phone, ['--json', 'pull', "/sdcard/it's.txt", '/home/tester/out']);
  is(r.exitCode, 0, r.stderr);
  is(phone.saved['/home/tester/out'].toString(), 'hello');
  const missing = await createPhone();
  const failed = await adb(missing, ['pull', '/sdcard/none', '/home/tester/out']);
  is(failed.exitCode, 1);
  ok(failed.stderr.includes('not found'), failed.stderr);
  is(Object.keys(missing.saved), []);
});

test('pull refuses a phone without shell_v2 after releasing it', async () => {
  const phone = await createPhone({ features: 'cmd' });
  const r = await adb(phone, ['pull', '/sdcard/a', '/home/tester/out']);
  is(r.exitCode, 1);
  ok(r.stderr.includes('no shell_v2'), r.stderr);
  is(phone.kinds().slice(-2), released);
  is(Object.keys(phone.saved), []);
});

test('no granted phone, a missing key and bad flags each say what to do', async () => {
  const none = await adb(await createPhone({ devices: [] }), ['connect']);
  ok(none.stderr.includes('usb request'), none.stderr);
  const phone = await createPhone();
  delete phone.files[KEY];
  const r = await adb(phone, ['connect']);
  ok(r.stderr.includes(`${KEY} (ENOENT)`), r.stderr);
  is(phone.kinds(), ['usb.list']);
  for (const words of [['--timeout', 'soon', 'connect'], ['--wat', 'connect'], ['frobnicate']])
    is((await adb(await createPhone(), words)).exitCode, 1);
});

test('view serves the screen behind a secret path, taps in device pixels and ends on Stop', async () => {
  const phone = await createPhone({
    commands: {
      'wm size': { out: 'Physical size: 1080x2400\n' },
      'input tap 540 1200': {},
      'input keyevent KEYCODE_HOME': {},
    },
  });
  let settle;
  const opened = new Promise((resolve) => {
    settle = resolve;
  });
  const exec = {
    spawn: async (argv) => {
      settle(argv);
      return { exitCode: 0, stdout: '', stderr: '' };
    },
  };
  const done = adb(phone, ['view'], {
    modules: { http, 'sliccy:exec': exec },
    env: { SLICC_PAGE_LOOPBACK_URL: 'http://127.0.0.1:{port}' },
  });
  const [command, verb, url] = await opened;
  is([command, verb], ['playwright-cli', 'open']);
  is((await fetch(new URL('/', url))).status, 404);
  is((await fetch(new URL('/guess/info', url))).status, 404);
  ok((await (await fetch(url)).text()).includes("from './view.js'"));
  is(await (await fetch(`${url}info`)).json(), {
    model: 'Test Phone',
    width: 544,
    height: 1200,
    deviceWidth: 1080,
    deviceHeight: 2400,
  });
  const post = async (name, body) =>
    (await fetch(url + name, { method: 'POST', body: JSON.stringify(body) })).status;
  is(await post('tap', { x: 540, y: 1200 }), 204);
  is(await post('tap', { x: '1; reboot', y: 2 }), 400);
  is(await post('key', { name: 'KEYCODE_HOME' }), 204);
  is(await post('key', { name: 'KEYCODE_POWER; reboot' }), 400);
  is(await post('stop', {}), 204);
  const r = await done;
  is(r.exitCode, 0, r.stderr);
  is(
    phone.seen.commands.filter((service) => /input|reboot/.test(service)),
    ['shell,v2,raw:input tap 540 1200', 'shell,v2,raw:input keyevent KEYCODE_HOME']
  );
  is(phone.kinds().slice(-2), released);
});

test('--help prints the usage without a device', async () => {
  for (const words of [['--help'], ['-h'], [], ['connect', '--help']]) {
    const phone = await createPhone();
    const r = await adb(phone, words);
    is(r.exitCode, 0, r.stderr);
    ok(r.stdout.startsWith('adb — drive an Android phone'));
    is(phone.calls, []);
  }
});
