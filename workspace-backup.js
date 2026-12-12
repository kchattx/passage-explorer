import { documentPage } from './documents.js?v=full-reference-1';
import { defaultEmbedder, embedders } from './embedders.js';
import { referenceBooks } from './references.js?v=download-progress-1';

const format = 'passage-explorer-workspace';
const version = 1;
const referenceById = new Map(referenceBooks.map(book => [book.id, book]));

export function emptyIndex() {
  return { rows: [], fileIds: [], embedder: defaultEmbedder, granularity: 'passages' };
}

export function serializeBackup({ files, index, embedder, granularity }) {
  return JSON.stringify({
    format,
    version,
    files: files.map(({ id, name, html, parts }) => parts
      ? { id, reference: true }
      : { id, name, html }),
    embedder,
    granularity,
    index,
  }, (key, value) => value instanceof Float32Array ? Array.from(value) : value);
}

function validGranularity(value) {
  return value === 'sentences' || value === 'passages';
}

function restoreVector(value, embedder) {
  if (embedders[embedder].model) {
    if (Array.isArray(value) && value.length === 384 &&
        value.every(component => Number.isFinite(component) && Math.abs(component) <= 1.000001)) {
      return new Float32Array(value);
    }
  } else if (value && typeof value === 'object' && !Array.isArray(value) &&
      Object.values(value).every(component => Number.isFinite(component) && component >= 0 && component <= 1)) {
    return value;
  }
  throw new Error('A saved embedding has the wrong shape or contains invalid numbers.');
}

function restoreIndex(source, files) {
  if (!source || typeof source.embedder !== 'string' || !Object.hasOwn(embedders, source.embedder) ||
      !validGranularity(source.granularity) || !Array.isArray(source.rows) || !Array.isArray(source.fileIds)) {
    throw new Error('The saved index is invalid.');
  }
  const fileIds = new Set(source.fileIds);
  if (fileIds.size !== source.fileIds.length) throw new Error('The index lists a document twice.');

  // Consume each expected unit once. This detects missing, duplicate, and stale anchors.
  const remaining = new Map();
  for (const id of fileIds) {
    const file = files.get(id);
    if (!file || file.parts) throw new Error('The index points to an unknown uploaded document.');
    const units = source.granularity === 'sentences' ? file.sentences : file.blocks;
    remaining.set(id, new Map(units.map(unit => [unit.key, unit])));
  }

  const rows = source.rows.map(row => {
    const units = remaining.get(row?.fileId);
    const unit = units?.get(row?.key);
    if (!unit || unit.text !== row.text || unit.heading !== row.heading) {
      throw new Error('A saved embedding does not match its document text.');
    }
    units.delete(row.key);
    return { ...unit, fileId: row.fileId, vector: restoreVector(row.vector, source.embedder) };
  });
  if ([...remaining.values()].some(units => units.size)) {
    throw new Error('The saved index is missing embeddings for an indexed document.');
  }
  return { rows, fileIds: [...fileIds], embedder: source.embedder, granularity: source.granularity };
}

export function parseBackup(text) {
  let backup;
  try {
    backup = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid workspace JSON.');
  }
  if (backup?.format !== format || backup.version !== version) {
    throw new Error('This is not a supported Passage Explorer workspace backup.');
  }
  if (!Array.isArray(backup.files) || typeof backup.embedder !== 'string' ||
      !Object.hasOwn(embedders, backup.embedder) || !validGranularity(backup.granularity)) {
    throw new Error('The document list or workspace settings are invalid.');
  }

  const files = new Map();
  for (const file of backup.files) {
    if (typeof file?.id !== 'string' || !file.id || files.has(file.id)) {
      throw new Error('The backup has missing or repeated document IDs.');
    }
    if (file.reference === true) {
      const reference = referenceById.get(file.id);
      if (!reference) throw new Error('The backup refers to an unknown example book.');
      files.set(file.id, reference);
    } else {
      if (referenceById.has(file.id) || typeof file.name !== 'string' || !file.name ||
          typeof file.html !== 'string') {
        throw new Error('An uploaded document is missing its name or HTML.');
      }
      const { id, name, html } = file;
      files.set(id, { id, name, html, ...documentPage(html) });
    }
  }

  return {
    files: [...files.values()],
    index: restoreIndex(backup.index, files),
    embedder: backup.embedder,
    granularity: backup.granularity,
  };
}
