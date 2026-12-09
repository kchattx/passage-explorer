const pdfBase = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.149/legacy/build/';
const markedUrl = 'https://cdn.jsdelivr.net/npm/marked@16.4.2/lib/marked.esm.js';

const formats = new Map([
  ['html', 'html'], ['htm', 'html'], ['pdf', 'pdf'], ['txt', 'text'],
  ['md', 'markdown'], ['markdown', 'markdown'], ['mdown', 'markdown'], ['mkd', 'markdown'],
  ['text/html', 'html'], ['application/pdf', 'pdf'], ['text/plain', 'text'],
  ['text/markdown', 'markdown'], ['text/x-markdown', 'markdown'],
]);

export function importFormat(file) {
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase();
  return formats.get(extension) ?? formats.get(file.type.toLowerCase());
}

const escapeHtml = text => text.replace(/[&<>]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;',
})[character]);

function pageParagraphs(items) {
  const paragraphs = [];
  let paragraph = '';
  let line = '';
  let previousLine;
  let first;
  let last;

  function flushLine() {
    const text = line.trim();
    if (text) {
      const size = Math.max(1, Math.hypot(first.transform[2], first.transform[3]));
      if (previousLine) {
        const verticalGap = previousLine.transform[5] - first.transform[5];
        const horizontalGap = Math.abs(previousLine.transform[4] - first.transform[4]);
        if ((verticalGap > size * 1.7 || verticalGap < -size / 2 || horizontalGap > size * 4) && paragraph) {
          paragraphs.push(paragraph);
          paragraph = '';
        }
      }
      paragraph += paragraph ? ' ' + text : text;
      previousLine = first;
    }
    line = '';
    first = last = undefined;
  }

  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str) {
      const [, , , , x, y] = item.transform;
      if (last && Math.abs(last.transform[5] - y) > Math.max(2, item.height / 2)) flushLine();
      if (last && !/\s$/.test(line) && !/^\s/.test(item.str) &&
          x - last.transform[4] - last.width > Math.max(1, item.height / 5)) line += ' ';
      first ??= item;
      line += item.str;
      last = item;
    }
    if (item.hasEOL) flushLine();
  }
  flushLine();
  if (paragraph) paragraphs.push(paragraph);
  return paragraphs;
}

async function pdfToHtml(file, onPage) {
  const { getDocument, GlobalWorkerOptions } = await import(pdfBase + 'pdf.mjs');
  GlobalWorkerOptions.workerSrc = pdfBase + 'pdf.worker.mjs';
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  try {
    const pdf = await task.promise;
    const sections = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      onPage(i, pdf.numPages);
      const page = await pdf.getPage(i);
      try {
        const { items } = await page.getTextContent();
        const paragraphs = pageParagraphs(items);
        if (paragraphs.length) {
          sections.push('<section><h2>Page ' + i + '</h2>' +
            paragraphs.map(text => '<p>' + escapeHtml(text) + '</p>').join('') + '</section>');
        }
      } finally {
        page.cleanup();
      }
    }
    if (!sections.length) {
      throw new Error('No selectable text found. Run OCR on this PDF before importing it.');
    }
    return sections.join('');
  } finally {
    await task.destroy();
  }
}

export async function convertImport(file, format, onPage = () => {}) {
  if (format === 'html') return { name: file.name, html: await file.text() };
  const basename = file.name.replace(/\.[^.]+$/, '') || file.name;
  let body;
  if (format === 'pdf') {
    body = await pdfToHtml(file, onPage);
  } else if (format === 'text') {
    const text = (await file.text()).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    body = text.split(/\n(?:[^\S\n]*\n)+/)
      .filter(Boolean)
      .map(paragraph => '<p>' + escapeHtml(paragraph).replace(/\n/g, '<br>\n') + '</p>')
      .join('');
  } else {
    const { marked } = await import(markedUrl);
    body = await marked.parse((await file.text()).replace(/^\uFEFF/, ''));
  }
  return {
    name: basename + '.html',
    html: '<!doctype html><meta charset="utf-8"><title>' + escapeHtml(basename) + '</title>' + body,
  };
}
