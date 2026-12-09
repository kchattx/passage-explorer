import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { parse } from 'node-html-parser';
import { context } from './ranking.js';
import { embedders } from './embedders.js';
import { referencePageSize } from './references.js';

const [part, output, ...models] = process.argv.slice(2);
if (!/^(12342|66\d|670)$/.test(part) || !output) {
  throw new Error('Usage: node build-references.mjs BOOK_ID OUTPUT_DIR [minilm bge]');
}
const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const directory = output + '/' + part;
const clean = text => text.replace(/\s+/g, ' ').trim();

function nuttall(source) {
  const html = parse(source);
  const paragraphs = html.querySelectorAll('p');
  const first = paragraphs.findIndex(node => node.querySelector('b a#Abacus'));
  if (first < 4) throw new Error('Could not locate the first encyclopedia entries.');
  let start = first;
  while (paragraphs[start - 1].querySelector('b a[id]')) start--;
  const last = paragraphs.findLastIndex(node => node.querySelector('b a[id]'));
  if (last < start + 14000 || !paragraphs[last].text.startsWith('Zymotic Diseases')) {
    throw new Error('Incomplete encyclopedia source.');
  }
  let heading = '';
  return paragraphs.slice(start, last + 1).map(node => {
    heading = node.querySelector('b a[id]')?.text ?? heading;
    return [heading, clean(node.text)];
  });
}

function webster(source) {
  const start = source.indexOf('*** START OF THE PROJECT GUTENBERG EBOOK');
  const end = source.indexOf('*** END OF THE PROJECT GUTENBERG EBOOK');
  if (start < 0 || end < start) throw new Error('Dictionary source markers are missing.');
  let content = source.slice(source.indexOf('\n', start), end);
  if (part === '660') {
    const main = content.indexOf('1 !>');
    if (main >= 0) content = content.slice(main + 4);
  }
  let heading = '';
  return content.trim().split(/\r?\n[ \t]*\r?\n/).filter(paragraph => paragraph.trim()).map(paragraph => {
    const text = clean(paragraph);
    const match = text.match(/^\|{0,2}([\p{Lu}][\p{L}*"'’` -]{0,50})\s+\([^)]{0,75}\)(?:\s*,\s*[a-z]|\.)/u);
    if (match) heading = match[1].replace(/[*"`]/g, '').trim();
    return [heading, text];
  });
}

const suffix = part === '12342' ? '-images.html' : '.txt';
const localFile = process.env.PASSAGE_REFERENCE_SOURCE;
let source;
if (localFile) source = await readFile(localFile, 'utf8');
else {
  const response = await fetch('https://www.gutenberg.org/cache/epub/' + part + '/pg' + part + suffix, {
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error('Source download failed for ' + part + ' (' + response.status + ').');
  source = await response.text();
}

const paragraphs = part === '12342' ? nuttall(source) : webster(source);
function sentences([heading, text]) {
  // Treat short parenthetical labels such as (Bot.) as part of the sentence.
  const masked = text.replace(/\([\p{L} &]{1,20}\.\)/gu, label => label.replace('.', '·'));
  const parts = [];
  let prefix = '';
  for (const { index, segment } of segmenter.segment(masked)) {
    const original = text.slice(index, index + segment.length).trim();
    if (!original) continue;
    if (/^(?:\d{1,2}|[a-z])\.$/i.test(original)) prefix += original + ' ';
    else {
      parts.push(prefix + original);
      prefix = '';
    }
  }
  if (prefix) parts.push(prefix.trim());
  return parts.map((sentence, i) => [heading, sentence, i === 0]);
}
const rows = paragraphs.flatMap(sentences);
if (rows.length < 10000) throw new Error('Source is unexpectedly short (' + rows.length + ' sentences).');
await mkdir(directory, { recursive: true });
const pages = Math.ceil(rows.length / referencePageSize);
for (let page = 0; page < pages; page++) {
  await writeFile(directory + '/page-' + page + '.json',
    JSON.stringify(rows.slice(page * referencePageSize, (page + 1) * referencePageSize)));
}
await writeFile(directory + '/meta.json', JSON.stringify({ rows: rows.length, pages }));
console.log(part + ': ' + rows.length + ' sentences in ' + pages + ' reader pages');

for (const id of models) {
  const config = embedders[id];
  if (!config?.model) throw new Error('Unsupported semantic model: ' + id);
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowLocalModels = false;
  env.backends.onnx.wasm.numThreads = 1;
  const model = await pipeline('feature-extraction', config.model, { dtype: 'q8', device: 'cpu' });
  const stream = createWriteStream(directory + '/' + id + '.bin');
  try {
    // Use the same context and pooling as the browser vectorizer.
    const batchSize = 48;
    for (let i = 0; i < rows.length; i += batchSize) {
      const input = rows.slice(i, i + batchSize).map(([heading, text], offset) => {
        const position = i + offset;
        return context(text, heading, rows[position - 1]?.[1], rows[position + 1]?.[1]);
      });
      const output = await model(input, { pooling: config.pooling, normalize: true });
      if (output.dims[0] !== input.length || output.dims[1] !== 384) throw new Error('Unexpected embedding shape.');
      const bytes = new Int8Array(output.data.length);
      for (let start = 0; start < bytes.length; start += 384) {
        let peak = 0;
        for (let j = start; j < start + 384; j++) peak = Math.max(peak, Math.abs(output.data[j]));
        if (!peak) continue;
        for (let j = start; j < start + 384; j++) bytes[j] = Math.round(127 * output.data[j] / peak);
      }
      if (!stream.write(Buffer.from(bytes.buffer))) await new Promise(resolve => stream.once('drain', resolve));
      if (i % (batchSize * 100) === 0) console.log(part + ' ' + id + ': ' + i + '/' + rows.length);
    }
    stream.end();
    await finished(stream);
  } finally {
    stream.destroy();
    await model.dispose();
  }
}
