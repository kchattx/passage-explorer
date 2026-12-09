import { readerPage } from './documents.js?v=full-reference-1';

export const referenceBooks = [
  { id: 'reference-nuttall', name: 'The Nuttall Encyclopædia', parts: ['12342'] },
  { id: 'reference-webster', name: 'Webster’s Revised Unabridged Dictionary',
    parts: Array.from({ length: 11 }, (_, i) => String(660 + i)) },
];

export const referenceRoot = new URL('./references/v1/', import.meta.url);
export const referencePageSize = 256;
const memory = new Map();

export async function referenceAsset(path, onCacheMiss) {
  const url = new URL(path, referenceRoot);
  const cache = await globalThis.caches?.open('passage-reference-v1').catch(() => undefined);
  const cached = await cache?.match(url);
  if (cached) return cached;
  onCacheMiss?.();
  const response = await fetch(url);
  if (!response.ok) throw new Error('Reference download unavailable (' + response.status + ').');
  // Keep a cached copy when browser storage permits it.
  if (cache) cache.put(url, response.clone()).catch(() => {});
  return response;
}

export function referenceJson(path) {
  if (!memory.has(path)) {
    memory.set(path, referenceAsset(path).then(response => response.json()).catch(error => {
      memory.delete(path);
      throw error;
    }));
  }
  return memory.get(path);
}

export const referenceKey = (part, row) => part + ':' + row;
const escapeHtml = text => text.replace(/[&<>]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;',
})[character]);

export async function renderReference(file, part, page) {
  const manifest = await referenceJson('manifest.json');
  const rows = await referenceJson(part + '/page-' + page + '.json');
  const sentences = rows.map(([heading, text], i) => ({
    key: referenceKey(part, page * referencePageSize + i), heading, text,
  }));
  let body = '<h1>' + escapeHtml(file.name) + '</h1>';
  let heading;
  let paragraph = '';
  function flush() {
    if (paragraph) body += '<p>' + paragraph + '</p>';
    paragraph = '';
  }
  sentences.forEach(({ key, text, heading: title }, i) => {
    if (heading !== title) {
      flush();
      if (title) body += '<h2>' + escapeHtml(title) + '</h2>';
      heading = title;
    }
    if (rows[i][2]) flush();
    paragraph += (paragraph ? ' ' : '') + '<span data-sentence="' + key + '">' + escapeHtml(text) + '</span>';
  });
  flush();
  return { page: readerPage('<body>' + body + '</body>'), sentences, pages: manifest[part].pages };
}
