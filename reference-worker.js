import { referenceAsset, referenceJson, referenceKey, referencePageSize } from './references.js';

const dimensions = 384;
const models = new Map();
let allResults;

function vectors(part, model) {
  if (model !== currentModel) {
    models.clear();
    currentModel = model;
  }
  if (!models.has(part)) {
    models.set(part, referenceAsset(part + '/' + model + '.bin')
      .then(response => response.arrayBuffer())
      .then(buffer => new Int8Array(buffer))
      .catch(error => {
        models.delete(part);
        throw error;
      }));
  }
  return models.get(part);
}
let currentModel;

async function rankBooks(books, model, pin, query) {
  const manifest = await referenceJson('manifest.json');
  const overlap = new Set(pin.overlap);
  const buckets = [[], []];
  for (const book of books) {
    const sameFile = book.id === pin.fileId;
    const bucket = buckets[sameFile ? 0 : 1];
    for (const part of book.parts) {
      const data = await vectors(part, model);
      if (data.length !== manifest[part].rows * dimensions) throw new Error('Reference index is incomplete.');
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
      if (data.books) allResults = await rankBooks(data.books, data.model, data.pin, data.query);
      const results = await readMatches(data.counts);
      self.postMessage({ id: data.id, results, totals: allResults.map(bucket => bucket.length) });
    } catch (error) {
      self.postMessage({ id: data.id, error: error.message });
    }
  });
};
