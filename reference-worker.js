import { referenceAsset, referenceJson, referenceKey, referencePageSize } from './references.js?v=download-progress-1';

const dimensions = 384;
const models = new Map();
let allResults;

async function fetchVectors(path, size, onProgress) {
  let downloading = false;
  const response = await referenceAsset(path, () => {
    downloading = true;
    onProgress(0);
  });
  if (!downloading || !response.body) return new Int8Array(await response.arrayBuffer());
  const bytes = new Int8Array(size);
  const reader = response.body.getReader();
  let offset = 0;
  let updated = -Infinity;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error('Reference index has an unexpected size.');
      bytes.set(value, offset);
      offset += value.length;
      const now = performance.now();
      if (now - updated >= 100) {
        onProgress(offset);
        updated = now;
      }
    }
    if (offset !== size) throw new Error('Reference index is incomplete.');
    onProgress(offset);
    return bytes;
  } finally {
    reader.releaseLock();
  }
}

function vectors(part, model, size, onProgress) {
  if (model !== currentModel) {
    models.clear();
    currentModel = model;
  }
  if (!models.has(part)) {
    models.set(part, fetchVectors(part + '/' + model + '.bin', size, onProgress).catch(error => {
      models.delete(part);
      throw error;
    }));
  }
  return models.get(part);
}
let currentModel;

async function rankBooks(books, model, pin, query, onProgress) {
  const manifest = await referenceJson('manifest.json');
  const total = books.flatMap(book => book.parts)
    .reduce((sum, part) => sum + manifest[part].rows * dimensions, 0);
  let ready = 0;
  const overlap = new Set(pin.overlap);
  const buckets = [[], []];
  for (const book of books) {
    const sameFile = book.id === pin.fileId;
    const bucket = buckets[sameFile ? 0 : 1];
    for (const part of book.parts) {
      const size = manifest[part].rows * dimensions;
      const data = await vectors(part, model, size, loaded => onProgress({ stage: 'index', loaded: ready + loaded, total }));
      if (data.length !== size) throw new Error('Reference index is incomplete.');
      ready += size;
      for (let offset = 0; offset < data.length; offset += dimensions) {
        const row = offset / dimensions;
        if (sameFile && overlap.has(referenceKey(part, row))) continue;
        let dot = 0;
        let lengthSquared = 0;
        for (let i = 0; i < dimensions; i++) {
          const value = data[offset + i];
          dot += value * query[i];
          lengthSquared += value * value;
        }
        const score = lengthSquared ? Math.max(-1, Math.min(1, dot / Math.sqrt(lengthSquared))) : 0;
        bucket.push({ fileId: book.id, part, row, score });
      }
    }
  }
  return buckets.map(bucket => bucket.sort((a, b) => b.score - a.score));
}

async function readMatches(counts) {
  return Promise.all(allResults.map((bucket, i) =>
    Promise.all(bucket.slice(0, counts[i]).map(async hit => {
      const page = Math.floor(hit.row / referencePageSize);
      const rows = await referenceJson(hit.part + '/page-' + page + '.json');
      return { ...hit, key: referenceKey(hit.part, hit.row), text: rows[hit.row % referencePageSize][1] };
    }))
  ));
}

// Serialize requests so a superseded search cannot replace the ranking during pagination.
let jobs = Promise.resolve();
self.onmessage = ({ data }) => {
  jobs = jobs.then(async () => {
    try {
      if (data.books) {
        allResults = await rankBooks(data.books, data.model, data.pin, data.query, progress =>
          self.postMessage({ id: data.id, progress }));
      }
      const results = await readMatches(data.counts);
      self.postMessage({ id: data.id, results, totals: allResults.map(bucket => bucket.length) });
    } catch (error) {
      self.postMessage({ id: data.id, error: error.message });
    }
  });
};
