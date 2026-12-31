const fs = require('node:fs');
const zlib = require('node:zlib');

var crc32 = function (buf) {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};
var toBytes = function (str) {
  return new TextEncoder().encode(str);
};
var u16 = function (v) {
  return new Uint8Array([v & 0xff, (v >> 8) & 0xff]);
};
var u32 = function (v) {
  return new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]);
};
var cat = function (arrays) {
  let t = 0;
  for (const a of arrays) t += a.length;
  const r = new Uint8Array(t);
  let p = 0;
  for (const a of arrays) {
    r.set(a, p);
    p += a.length;
  }
  return r;
};

var SIG_LOCAL = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
var SIG_CD = new Uint8Array([0x50, 0x4b, 0x01, 0x02]);
var SIG_EOCD = new Uint8Array([0x50, 0x4b, 0x05, 0x06]);

var buildZip = function (entries, opts = {}) {
  const parts = [],
    cds = [];
  let off = 0;
  for (const e of entries) {
    const n = toBytes(e.path),
      d = e.data,
      c = crc32(d);
    const packed = opts.deflate ? zlib.deflateRawSync(d) : d;
    const method = packed.length < d.length ? 8 : 0;
    const flags = n.length === e.path.length ? 0 : 0x0800;
    const z = method ? packed : d;
    const lh = cat([
      SIG_LOCAL,
      u16(20),
      u16(flags),
      u16(method),
      u32(0),
      u32(c),
      u32(z.length),
      u32(d.length),
      u16(n.length),
      u16(0),
      n,
    ]);
    const cd = cat([
      SIG_CD,
      u16(20),
      u16(20),
      u16(flags),
      u16(method),
      u32(0),
      u32(c),
      u32(z.length),
      u32(d.length),
      u16(n.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(off),
      n,
    ]);
    parts.push(cat([lh, z]));
    cds.push(cd);
    off += lh.length + z.length;
  }
  let cdsz = 0;
  for (const cd of cds) cdsz += cd.length;
  return cat([
    ...parts,
    ...cds,
    cat([
      SIG_EOCD,
      u16(0),
      u16(0),
      u16(entries.length),
      u16(entries.length),
      u32(cdsz),
      u32(off),
      u16(0),
    ]),
  ]);
};

var readZip = function (bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const end = b.lastIndexOf(Buffer.from(SIG_EOCD));
  if (end < 0) throw new Error('not a .pptx: it is not a ZIP archive');
  const count = b.readUInt16LE(end + 10);
  const entries = [];
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50)
      throw new Error('not a .pptx: the ZIP directory is damaged');
    const flags = b.readUInt16LE(at + 8),
      method = b.readUInt16LE(at + 10),
      size = b.readUInt32LE(at + 20);
    const nameLen = b.readUInt16LE(at + 28),
      local = b.readUInt32LE(at + 42);
    const path = b.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    if (path.endsWith('/')) continue;
    if (flags & 1 || (method !== 0 && method !== 8))
      throw new Error(`cannot read ${path}: encrypted or packed with method ${method}`);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(start, start + size);
    entries.push({ path, data: method === 8 ? zlib.inflateRawSync(raw) : raw });
  }
  return entries;
};

const EMU = 914400;
var emu = function (inches) {
  return Math.round(inches * EMU);
};
var escXml = function (s) {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
};
var trunc = function (s, max) {
  if (!s || s.length <= max) return s || '';
  return s.substring(0, max - 3) + '...';
};

const GRP_SP = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;

const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_OFF = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const NS_PRES = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';

var COLOR_THEMES = [
  {
    dark: '0D1B2A',
    dark2: '1A3A5C',
    accent: '2D1B69',
    accentBar: 'E63946',
    highlightBar: 'FFD166',
    cardBg: '1B2838',
    cardBorder: '2A3A4A',
    muted: 'A0AEC0',
    dim: '6E7E8E',
    good: '06D6A0',
    poor: 'EF476F',
    warning: 'FFD166',
    neutral: '60A5FA',
    purple: 'A78BFA',
  },
  {
    dark: '0A2E36',
    dark2: '134E5E',
    accent: '1B3A4B',
    accentBar: 'FF6B6B',
    highlightBar: 'FEC89A',
    cardBg: '163B45',
    cardBorder: '1E5060',
    muted: '8ECAE6',
    dim: '6B9DAD',
    good: '52B788',
    poor: 'FF6B6B',
    warning: 'FEC89A',
    neutral: '48BFE3',
    purple: 'B185DB',
  },
  {
    dark: '1A1A2E',
    dark2: '16213E',
    accent: '0F3460',
    accentBar: '00B4D8',
    highlightBar: 'CAF0F8',
    cardBg: '222240',
    cardBorder: '2A2A50',
    muted: '90E0EF',
    dim: '7B8FA1',
    good: '76C893',
    poor: 'FF5C8A',
    warning: 'FFB347',
    neutral: '48BFE3',
    purple: '9D8FE0',
  },
  {
    dark: '1B2A41',
    dark2: '324A5F',
    accent: '0B3D2E',
    accentBar: '2EC4B6',
    highlightBar: 'CBF3F0',
    cardBg: '243448',
    cardBorder: '3A5468',
    muted: '8ED1C0',
    dim: '7A9E9F',
    good: '2EC4B6',
    poor: 'E56B6F',
    warning: 'FFCB77',
    neutral: '6FAEDB',
    purple: 'B09ADB',
  },
  {
    dark: '1C1C1C',
    dark2: '2D2D2D',
    accent: '3D2C2E',
    accentBar: 'F4A261',
    highlightBar: 'F4E285',
    cardBg: '2A2A2A',
    cardBorder: '404040',
    muted: 'C4B59D',
    dim: '8A8A8A',
    good: '6BCB77',
    poor: 'E76F51',
    warning: 'F4A261',
    neutral: '6FAEDB',
    purple: 'C77DFF',
  },
  {
    dark: '1A0A2E',
    dark2: '2B1055',
    accent: '3A1078',
    accentBar: 'F72585',
    highlightBar: 'FFC2D1',
    cardBg: '240E3E',
    cardBorder: '3A1868',
    muted: 'C8A8E0',
    dim: '8866AA',
    good: '57CC99',
    poor: 'F72585',
    warning: 'FFB703',
    neutral: '7ECBF5',
    purple: 'B5179E',
  },
  {
    dark: '1B2D1B',
    dark2: '2D4A2D',
    accent: '1A3C1A',
    accentBar: 'DAA520',
    highlightBar: 'F0E68C',
    cardBg: '243824',
    cardBorder: '3A5A3A',
    muted: 'A8C8A8',
    dim: '7A9A7A',
    good: '66BB6A',
    poor: 'EF5350',
    warning: 'DAA520',
    neutral: '64B5F6',
    purple: 'BA68C8',
  },
];

var themeColors = function (index = Math.floor(Math.random() * COLOR_THEMES.length)) {
  const theme = COLOR_THEMES[index];
  return {
    ...theme,
    textLight: 'FFFFFF',
    textMutedDark: theme.muted,
    textDimDark: theme.dim,
    light: LIGHT,
  };
};

const LIGHT = {
  bg: 'F8F9FA',
  bg2: 'FFFFFF',
  text: '1A1A1A',
  textMuted: '555555',
  textDim: '888888',
  card: 'FFFFFF',
  cardBorder: 'E0E0E0',
};

let _shapeId = 100;
var nextId = function () {
  return _shapeId++;
};

var textRun = function (text, opts = {}) {
  const sz = opts.size || 1400;
  const bA = opts.bold ? ' b="1"' : '';
  const iA = opts.italic ? ' i="1"' : '';
  return `<a:r><a:rPr lang="en-US" sz="${sz}"${bA}${iA} dirty="0"><a:solidFill><a:srgbClr val="${opts.color || '000000'}"/></a:solidFill><a:latin typeface="${opts.font || 'Source Sans Pro'}"/></a:rPr><a:t>${escXml(text)}</a:t></a:r>`;
};
var para = function (runs, opts = {}) {
  const al = opts.align === 'center' ? 'ctr' : opts.align === 'right' ? 'r' : 'l';
  const sp = opts.lnSpc ? `<a:lnSpc><a:spcPct val="${opts.lnSpc}"/></a:lnSpc>` : '';
  return `<a:p><a:pPr algn="${al}">${sp}</a:pPr>${Array.isArray(runs) ? runs.join('') : runs}</a:p>`;
};
var multiPara = function (texts, opts = {}) {
  return texts
    .map((t) => para(textRun(t, opts), { lnSpc: opts.lnSpc, align: opts.align }))
    .join('');
};
var textBox = function (x, y, w, h, paragraphs, opts = {}) {
  const anc = opts.va === 'm' ? 'ctr' : opts.va === 'b' ? 'b' : 't';
  const alpha = opts.fillAlpha === undefined ? '' : `<a:alpha val="${opts.fillAlpha}"/>`;
  const fill = opts.fill
    ? `<a:solidFill><a:srgbClr val="${opts.fill}"${alpha ? `>${alpha}</a:srgbClr>` : '/>'}</a:solidFill>`
    : '<a:noFill/>';
  const ln = opts.border
    ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${opts.border}"/></a:solidFill></a:ln>`
    : '';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${nextId()}" name="TB"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}${ln}</p:spPr><p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="${anc}"/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
};
var rectShape = function (x, y, w, h, fill, opts = {}) {
  const pr = opts.rr ? 'roundRect' : 'rect';
  const av = opts.rr ? '<a:gd name="adj" fmla="val 5000"/>' : '';
  const ln = opts.border
    ? `<a:ln w="9525"><a:solidFill><a:srgbClr val="${opts.border}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${nextId()}" name="R"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm><a:prstGeom prst="${pr}"><a:avLst>${av}</a:avLst></a:prstGeom><a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>${ln}</p:spPr></p:sp>`;
};
var slideXml = function (bgColor, shapes) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}">
  <p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgColor}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>${GRP_SP}${shapes}</p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
};

const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="${NS_A}" name="Custom">
  <a:themeElements>
    <a:clrScheme name="Custom">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Custom">
      <a:majorFont><a:latin typeface="Source Sans Pro"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Source Sans Pro"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Custom">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>`;

var assemblePptx = function (slideXmls, meta = {}) {
  const title = meta.title || 'Presentation';
  const author = meta.author || 'SLICC';
  const now = new Date().toISOString();
  const files = {};

  let ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="${NS_CT}">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`;
  for (let i = 0; i < slideXmls.length; i++)
    ct += `\n  <Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`;
  ct += '\n</Types>';
  files['[Content_Types].xml'] = ct;

  files['_rels/.rels'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="${NS_REL}/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${NS_OFF}/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  files['docProps/core.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escXml(title)}</dc:title><dc:creator>${escXml(author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
  files['docProps/app.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Office PowerPoint</Application><Slides>${slideXmls.length}</Slides></Properties>`;

  let sldIds = '';
  for (let i = 0; i < slideXmls.length; i++)
    sldIds += `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`;
  files['ppt/presentation.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="12192000"/></p:presentation>`;

  let pr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${NS_OFF}/theme" Target="theme/theme1.xml"/>`;
  for (let i = 0; i < slideXmls.length; i++)
    pr += `<Relationship Id="rId${i + 3}" Type="${NS_OFF}/slide" Target="slides/slide${i + 1}.xml"/>`;
  pr += '</Relationships>';
  files['ppt/_rels/presentation.xml.rels'] = pr;

  files['ppt/theme/theme1.xml'] = THEME_XML;
  files['ppt/slideMasters/slideMaster1.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${NS_OFF}/theme" Target="../theme/theme1.xml"/></Relationships>`;
  files['ppt/slideLayouts/slideLayout1.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;

  const slideRel = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;
  for (let i = 0; i < slideXmls.length; i++) {
    files[`ppt/slides/slide${i + 1}.xml`] = slideXmls[i];
    files[`ppt/slides/_rels/slide${i + 1}.xml.rels`] = slideRel;
  }

  const zipEntries = [{ path: '[Content_Types].xml', data: toBytes(files['[Content_Types].xml']) }];
  for (const p of Object.keys(files)
    .filter((p) => p !== '[Content_Types].xml')
    .sort()) {
    zipEntries.push({ path: p, data: toBytes(files[p]) });
  }
  return buildZip(zipEntries);
};

var picShape = function (x, y, w, h, rId) {
  return (
    `<p:pic>` +
    `<p:nvPicPr><p:cNvPr id="${nextId()}" name="img"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `</p:pic>`
  );
};

var slideWithImagesXml = function (bgColor, shapes) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}">
  <p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgColor}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>${GRP_SP}${shapes}</p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
};

var imageSlideXml = function (caption, rId = 'rId2') {
  const capShape = caption
    ? textBox(
        0.5,
        6.2,
        12.33,
        0.7,
        para(textRun(caption, { size: 1200, color: 'FFFFFF' }), { align: 'center' }),
        { fill: '000000', fillAlpha: 50000 }
      )
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}">
  <p:cSld>
    <p:bg><p:bgPr>
      <a:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>
      <a:effectLst/>
    </p:bgPr></p:bg>
    <p:spTree>${GRP_SP}${capShape}</p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
};

var imageType = function (bytes) {
  const head = Buffer.from(bytes.subarray(0, 4)).toString('hex');
  if (head === '89504e47') return 'png';
  return head.startsWith('ffd8ff') ? 'jpeg' : null;
};

var fetchImage = async function (url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    const ext = imageType(bytes);
    return ext ? { bytes, ext } : null;
  } catch {
    return null;
  }
};

var assemblePptxWithImages = function (slideXmls, images, meta) {
  meta = meta || {};
  const title = meta.title || 'Presentation';
  const author = meta.author || 'SLICC';
  const now = new Date().toISOString();
  const n = slideXmls.length;

  const slideImages = {};
  for (const img of images) {
    if (!slideImages[img.slideIndex]) slideImages[img.slideIndex] = [];
    slideImages[img.slideIndex].push(img);
  }

  let sldIds = '';
  let ctSlides = '';
  for (let i = 0; i < n; i++) {
    sldIds += `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`;
    ctSlides += `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`;
  }

  const files = {};

  files['[Content_Types].xml'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="${NS_CT}">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Default Extension="png" ContentType="image/png"/>${ctSlides}
</Types>`;

  files['_rels/.rels'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="${NS_REL}/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${NS_OFF}/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  files['docProps/core.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escXml(title)}</dc:title><dc:creator>${escXml(author)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`;
  files['docProps/app.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Office PowerPoint</Application><Slides>${n}</Slides></Properties>`;
  files['ppt/presentation.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="12192000"/></p:presentation>`;

  let pr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="${NS_OFF}/theme" Target="theme/theme1.xml"/>`;
  for (let i = 0; i < n; i++)
    pr += `<Relationship Id="rId${i + 3}" Type="${NS_OFF}/slide" Target="slides/slide${i + 1}.xml"/>`;
  pr += '</Relationships>';
  files['ppt/_rels/presentation.xml.rels'] = pr;

  files['ppt/theme/theme1.xml'] = THEME_XML;
  files['ppt/slideMasters/slideMaster1.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="${NS_OFF}/theme" Target="../theme/theme1.xml"/></Relationships>`;
  files['ppt/slideLayouts/slideLayout1.xml'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;

  for (let i = 0; i < n; i++) {
    const slideNum = i + 1;
    files[`ppt/slides/slide${slideNum}.xml`] = slideXmls[i];
    const imgs = slideImages[slideNum] || [];
    let slideRel = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`;
    for (const img of imgs) {
      const ext = img.ext === 'jpg' ? 'jpeg' : img.ext || 'jpeg';
      const fname = `image${img.mediaIndex}.${ext === 'jpeg' ? 'jpg' : ext}`;
      slideRel += `<Relationship Id="rId${img.mediaIndex + 1}" Type="${NS_OFF}/image" Target="../media/${fname}"/>`;
      files[`ppt/media/${fname}`] = img.bytes;
    }
    slideRel += '</Relationships>';
    files[`ppt/slides/_rels/slide${slideNum}.xml.rels`] = slideRel;
  }

  const zipEntries = [{ path: '[Content_Types].xml', data: toBytes(files['[Content_Types].xml']) }];
  for (const p of Object.keys(files)
    .filter((p) => p !== '[Content_Types].xml')
    .sort()) {
    const val = files[p];
    zipEntries.push({ path: p, data: val instanceof Uint8Array ? val : toBytes(val) });
  }
  return buildZip(zipEntries);
};

const SLIDE_PATH = /^ppt\/slides\/slide(\d+)\.xml$/;
const TEXT_NODE = /(<a:t(?:\s[^>]*)?>)([^<]*)(<\/a:t>)/g;

var unescXml = function (s) {
  return s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|lt|gt|quot|apos|amp);/g, (m, hex, dec) => {
    if (hex || dec) return String.fromCodePoint(hex ? parseInt(hex, 16) : parseInt(dec, 10));
    return { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' }[m];
  });
};

var openDeck = function (bytes) {
  const entries = readZip(bytes);
  if (!entries.some((e) => e.path === 'ppt/presentation.xml'))
    throw new Error('not a .pptx: the ZIP archive has no ppt/presentation.xml');
  return entries;
};

var slidesOf = function (entries) {
  return entries
    .filter((e) => SLIDE_PATH.test(e.path))
    .sort((a, b) => SLIDE_PATH.exec(a.path)[1] - SLIDE_PATH.exec(b.path)[1]);
};

var xmlOf = function (entries, path) {
  const entry = entries.find((e) => e.path === path);
  if (!entry) throw new Error(`not a .pptx: the ZIP archive has no ${path}`);
  return new TextDecoder().decode(entry.data);
};

var readDeck = function (bytes) {
  return slidesOf(openDeck(bytes)).map((e, i) => ({
    slide: i + 1,
    text: [...new TextDecoder().decode(e.data).matchAll(TEXT_NODE)]
      .map((m) => unescXml(m[2]).trim())
      .filter(Boolean),
  }));
};

var replaceText = function (bytes, find, replacement) {
  let count = 0;
  const entries = openDeck(bytes);
  for (const e of slidesOf(entries)) {
    const xml = new TextDecoder().decode(e.data).replace(TEXT_NODE, (node, open, text, close) => {
      const parts = unescXml(text).split(find);
      if (parts.length === 1) return node;
      count += parts.length - 1;
      return open + escXml(parts.join(replacement)) + close;
    });
    e.data = toBytes(xml);
  }
  return { count, bytes: buildZip(entries, { deflate: true }) };
};

const LAYOUT = 'ppt/slideLayouts/slideLayout1.xml';

var addTextSlide = function (bytes, title, body = '') {
  const entries = openDeck(bytes);
  const num = Math.max(0, ...slidesOf(entries).map((e) => Number(SLIDE_PATH.exec(e.path)[1]))) + 1;
  const presentation = xmlOf(entries, 'ppt/presentation.xml');
  const rels = xmlOf(entries, 'ppt/_rels/presentation.xml.rels');
  const layout = xmlOf(entries, LAYOUT);
  const next = (xml, re, floor) =>
    Math.max(floor, ...[...xml.matchAll(re)].map((m) => Number(m[1]))) + 1;
  const sldId = next(presentation, /<p:sldId\s[^>]*?\bid="(\d+)"/g, 255);
  const rId = next(rels, /\bId="rId(\d+)"/g, 0);
  const size = /<p:sldSz\s[^>]*?\bcx="(\d+)"[^>]*?\bcy="(\d+)"/.exec(presentation);
  const [cx, cy] = size ? [Number(size[1]), Number(size[2])] : [emu(13.333), emu(7.5)];
  const shape = (id, name, ph, y, h, text) => {
    const placed = layout
      .split('<p:ph')
      .slice(1)
      .some((tag) => ph.known.test(tag.slice(0, tag.indexOf('>'))));
    const at = (n) => Math.round(n);
    const xfrm = placed
      ? ''
      : `<a:xfrm><a:off x="${at(cx * 0.05)}" y="${at(cy * y)}"/><a:ext cx="${at(cx * 0.9)}" cy="${at(cy * h)}"/></a:xfrm>`;
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph.tag}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${escXml(text)}</a:t></a:r></a:p></p:txBody></p:sp>`;
  };
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_OFF}" xmlns:p="${NS_PRES}"><p:cSld><p:spTree>${GRP_SP}${shape(2, 'Title', { tag: 'type="title"', known: /type="(?:ctrT|t)itle"/ }, 0.06, 0.16, title)}${shape(3, 'Body', { tag: 'idx="1"', known: /idx="1"/ }, 0.26, 0.64, body)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const set = (path, text) => {
    entries.find((e) => e.path === path).data = toBytes(text);
  };
  const before = (xml, close, part) => {
    if (!xml.includes(close)) throw new Error(`not a .pptx this can edit: no ${close}`);
    return xml.replace(close, () => part + close);
  };
  set(
    'ppt/presentation.xml',
    before(presentation, '</p:sldIdLst>', `<p:sldId id="${sldId}" r:id="rId${rId}"/>`)
  );
  set(
    'ppt/_rels/presentation.xml.rels',
    before(
      rels,
      '</Relationships>',
      `<Relationship Id="rId${rId}" Type="${NS_OFF}/slide" Target="slides/slide${num}.xml"/>`
    )
  );
  set(
    '[Content_Types].xml',
    before(
      xmlOf(entries, '[Content_Types].xml'),
      '</Types>',
      `<Override PartName="/ppt/slides/slide${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
  );
  entries.push({ path: `ppt/slides/slide${num}.xml`, data: toBytes(xml) });
  entries.push({
    path: `ppt/slides/_rels/slide${num}.xml.rels`,
    data: toBytes(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${NS_REL}"><Relationship Id="rId1" Type="${NS_OFF}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`
    ),
  });
  return { slides: slidesOf(entries).length, bytes: buildZip(entries, { deflate: true }) };
};

var writePptx = async function (zipData, outputPath) {
  await fs.promises.writeFile(outputPath, zipData);
  return `${zipData.length} ${outputPath}`;
};

module.exports = {
  COLOR_THEMES,
  addTextSlide,
  assemblePptx,
  assemblePptxWithImages,
  buildZip,
  emu,
  escXml,
  fetchImage,
  imageSlideXml,
  imageType,
  multiPara,
  para,
  picShape,
  readDeck,
  readZip,
  rectShape,
  replaceText,
  slideWithImagesXml,
  slideXml,
  textBox,
  textRun,
  themeColors,
  trunc,
  writePptx,
};
