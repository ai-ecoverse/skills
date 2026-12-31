const join = (parts) => {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

export class AnnexBSplitter {
  constructor(onPicture) {
    this.onPicture = onPicture;
    this.rest = new Uint8Array(0);
    this.nals = [];
    this.slice = false;
    this.key = false;
  }

  push(chunk) {
    const bytes = join([this.rest, chunk]);
    const starts = [];
    for (let i = 0; i + 2 < bytes.length; i++)
      if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1) starts.push(i);
    for (let i = 0; i + 1 < starts.length; i++) this.add(bytes.slice(starts[i], starts[i + 1]));
    this.rest = starts.length ? bytes.slice(starts.at(-1)) : bytes;
  }

  add(nal) {
    const type = nal[3] & 0x1f;
    const slice = type === 1 || type === 5;
    const first = slice && (nal[4] & 0x80) !== 0;
    if (this.slice && (!slice || first)) this.flush();
    this.nals.push(nal);
    this.slice ||= slice;
    this.key ||= type === 5;
  }

  flush() {
    this.onPicture(join(this.nals), this.key);
    this.nals = [];
    this.slice = false;
    this.key = false;
  }
}

export function toDevice(event, rect, { deviceWidth, deviceHeight }) {
  return {
    x: Math.round(((event.clientX - rect.left) / rect.width) * deviceWidth),
    y: Math.round(((event.clientY - rect.top) / rect.height) * deviceHeight),
  };
}
