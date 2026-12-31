const MULTI = 'multi-sheet';

function sheetsOf(file) {
  if (file?.[':type'] === MULTI) return file[':names'].map((name) => ({ name, sheet: file[name] }));
  if (!Array.isArray(file?.data)) throw new Error('this JSON file is not a DA sheet');
  return [{ name: null, sheet: file }];
}

function pick(file, name) {
  const sheets = sheetsOf(file);
  if (file[':type'] !== MULTI) {
    if (name) throw new Error('--sheet is only for a file with several sheets');
    return sheets[0];
  }
  const names = sheets.map((each) => each.name).join(', ');
  if (!name) throw new Error(`name the sheet with --sheet; this file has ${names}`);
  const found = sheets.find((each) => each.name === name);
  if (!found) throw new Error(`no sheet "${name}"; this file has ${names}`);
  return found;
}

const keysOf = (sheet) => (sheet.data?.length ? Object.keys(sheet.data[0]) : null);

function describe(file, name) {
  const sheets = name || file[':type'] !== MULTI ? [pick(file, name)] : sheetsOf(file);
  return sheets.map(({ name: each, sheet }) => ({
    name: each,
    keys: keysOf(sheet),
    rows: sheet.data?.length ?? 0,
  }));
}

function checkRows(file, name, rows) {
  const { sheet } = pick(file, name);
  if (!Array.isArray(rows)) throw new Error('the rows must be a JSON array');
  const keys = keysOf(sheet);
  if (!keys) throw new Error('the sheet has no rows yet, so there are no keys to check against');
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row))
      throw new Error(`row ${index} is not an object`);
    const missing = keys.filter((key) => !Object.hasOwn(row, key));
    const extra = Object.keys(row).filter((key) => !keys.includes(key));
    const problems = [
      missing.length && `missing: ${missing.join(', ')}`,
      extra.length && `unexpected: ${extra.join(', ')}`,
    ].filter(Boolean);
    if (problems.length)
      throw new Error(`row ${index}: ${problems.join('; ')}\nExpected keys: ${keys.join(', ')}`);
  });
}

const counted = (sheet, data = sheet.data ?? []) => ({
  ...sheet,
  total: data.length,
  limit: data.length,
  offset: 0,
  data,
});

function recalculate(file) {
  if (file[':type'] !== MULTI) return counted(pick(file).sheet);
  const next = { ...file };
  for (const { name, sheet } of sheetsOf(file)) next[name] = counted(sheet);
  return next;
}

function withRows(file, name, rows) {
  const { sheet } = pick(file, name);
  if (file[':type'] !== MULTI) return counted(sheet, rows);
  return recalculate({ ...file, [name]: { ...sheet, data: rows } });
}

module.exports = { checkRows, describe, recalculate, sheetsOf, withRows };
