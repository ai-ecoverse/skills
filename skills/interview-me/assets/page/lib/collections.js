const path = (...parts) => `/${parts.map(encodeURIComponent).join('/')}`;

export async function createCollection(xai, name) {
  const { collection_id: id } = await xai({
    method: 'POST',
    path: '/collections',
    body: { collection_name: name, field_definitions: [] },
  });
  if (!id) throw new Error('xAI returned no collection id');
  return id;
}

export async function listCollections(xai) {
  return (await xai({ method: 'GET', path: '/collections' })).collections || [];
}

export async function uploadFile(xai, file) {
  const { id } = await xai({ method: 'POST', path: '/files', file });
  if (!id) throw new Error(`xAI did not store ${file}`);
  return id;
}

export function attachFile(xai, collectionId, fileId, fields = {}) {
  return xai({
    method: 'POST',
    path: path('collections', collectionId, 'documents', fileId),
    body: { file_id: fileId, collection_id: collectionId, fields },
  });
}

export async function searchCollection(xai, collectionId, query, limit = 5) {
  const body = { query, limit, source: { collection_ids: [collectionId] } };
  return (await xai({ method: 'POST', path: '/documents/search', body })).matches || [];
}

export async function ingestDirectory(
  xai,
  folder,
  { collectionId, collectionName, listDir, onProgress = () => {} } = {}
) {
  let id = collectionId;
  if (!id) {
    id = await createCollection(xai, collectionName || `interview-me-${Date.now()}`);
    onProgress({ stage: 'created-collection', collectionId: id });
  }
  const files = [];
  for (const { name, type } of await listDir(folder)) {
    if (type !== 'file' || !/\.(md|txt)$/i.test(name)) continue;
    onProgress({ stage: 'uploading', filename: name });
    const fileId = await uploadFile(xai, `${folder.replace(/\/$/, '')}/${name}`);
    onProgress({ stage: 'attaching', filename: name, fileId });
    await attachFile(xai, id, fileId);
    files.push({ filename: name, fileId });
  }
  return { collectionId: id, files };
}
