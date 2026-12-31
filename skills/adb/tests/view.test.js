import test, { is } from 'tst';
import { AnnexBSplitter, toDevice } from '../assets/view.js';

const nal = (...bytes) => [0, 0, 1, ...bytes];

test('the splitter groups NAL units into whole pictures, whatever the chunk size', () => {
  const first = [...nal(0x67, 1, 2), ...nal(0x68, 3), ...nal(0x65, 0x80, 4), ...nal(0x65, 0x40, 5)];
  const second = nal(0x41, 0x80, 6);
  const stream = [...first, ...second, ...nal(0x67, 7), ...nal(0x65, 0x80, 8)];
  for (const size of [1, 3, 7, stream.length]) {
    const pictures = [];
    const splitter = new AnnexBSplitter((data, key) => pictures.push([[...data], key]));
    for (let at = 0; at < stream.length; at += size)
      splitter.push(Uint8Array.from(stream.slice(at, at + size)));
    is(pictures, [
      [first, true],
      [second, false],
    ]);
  }
});

test('a click maps to the phone screen, not to the smaller canvas', () => {
  const rect = { left: 10, top: 20, width: 270, height: 600 };
  is(toDevice({ clientX: 145, clientY: 320 }, rect, { deviceWidth: 1080, deviceHeight: 2400 }), {
    x: 540,
    y: 1200,
  });
});
