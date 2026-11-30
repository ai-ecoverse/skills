export function packFilename(json) {
  const parsed = JSON.parse(json);
  const entries = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {});
  const filename = entries[0]?.filename;
  if (typeof filename !== 'string' || !filename) {
    throw new Error(`npm pack --json printed no filename: ${json.slice(0, 200)}`);
  }
  return filename;
}
