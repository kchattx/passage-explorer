import { documentPage } from './documents.js';
import { context, rank } from './ranking.js';

const $ = id => document.getElementById(id);
const viewer = $('viewer');
const files = new Map();
const tabs = [];
let active;
let pin;
let index = { rows: [], fileIds: [] };
let busy = false;
let ready = false;
let renderRevision = 0;
let searchRevision = 0;
let worker;
let modelRequest = 0;
const pending = new Map();

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('passage-explorer', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('files', { keyPath: 'id' });
    request.result.createObjectStore('state');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function storage(store, method, ...args) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, method === 'put' ? 'readwrite' : 'readonly');
    const request = transaction.objectStore(store)[method](...args);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

function status(message) {
  const newFiles = [...files.keys()].some(id => !index.fileIds.includes(id));
  $('status').textContent = message ?? (index.rows.length
    ? index.rows.length + ' indexed passages' + (newFiles ? ' · New files waiting to be indexed' : '')
    : 'No index yet');
  $('run').disabled = busy || !ready || !files.size;
}

function button(label, action, className) {
  const element = document.createElement('button');
  element.textContent = label;
  if (className) element.className = className;
  element.onclick = action;
  return element;
}

function drawNavigation() {
  $('count').textContent = files.size;
  $('file-list').replaceChildren(...[...files.values()].map(file => {
    const row = button(file.name, () => openFile(file.id), 'row');
    row.title = file.name;
    row.setAttribute('aria-current', active?.fileId === file.id);
    return row;
  }));
  $('tabs').replaceChildren(...tabs.map(tab => {
    const group = document.createElement('div');
    group.className = tab === active ? 'tab active' : 'tab';
    const name = files.get(tab.fileId).name;
    const switchTab = button(name, () => activate(tab));
    switchTab.title = name;
    if (tab === active) switchTab.setAttribute('aria-current', 'true');
    const close = button('×', () => {
      const position = tabs.indexOf(tab);
      tabs.splice(position, 1);
      if (active === tab) activate(tabs[Math.min(position, tabs.length - 1)]);
      else drawNavigation();
    });
    close.setAttribute('aria-label', 'Close ' + name);
    group.append(switchTab, close);
    return group;
  }));
}

function openFile(fileId, key, newTab = false) {
  let tab = !newTab && (active?.fileId === fileId ? active : tabs.find(item => item.fileId === fileId));
  if (!tab) {
    tab = { fileId, scroll: 0 };
    tabs.push(tab);
  }
  activate(tab, key);
}

function activate(tab, key) {
  hideMenu();
  if (active) active.scroll = viewer.contentDocument?.scrollingElement?.scrollTop ?? active.scroll;
  active = tab;
  drawNavigation();
  viewer.hidden = !tab;
  $('empty').hidden = Boolean(tab);
  const revision = ++renderRevision;
  viewer.onload = () => {
    if (!tab || revision !== renderRevision) return;
    const doc = viewer.contentDocument;
    if (!doc?.scrollingElement) return;
    doc.scrollingElement.scrollTop = tab.scroll;
    if (key !== undefined) {
      const match = [...doc.querySelectorAll('[data-block]')].find(node => node.dataset.block === key);
      match?.setAttribute('data-jump', '');
      match?.scrollIntoView({ block: 'center' });
    }
    paintPin();
    doc.addEventListener('contextmenu', event => {
      const selection = selectionPin(doc, tab.fileId);
      if (!selection) return;
      event.preventDefault();
      const bounds = viewer.getBoundingClientRect();
      showMenu('Pin selected text', bounds.x + event.clientX, bounds.y + event.clientY,
        () => setPin(selection));
    });
    doc.addEventListener('keydown', event => {
      if (event.key === 'Escape') hideMenu();
    });
    doc.addEventListener('pointerdown', hideMenu);
  };
  if (tab) viewer.srcdoc = files.get(tab.fileId).page;
  else viewer.removeAttribute('srcdoc');
}

function textOffset(doc, node, offset) {
  const range = doc.createRange();
  range.selectNodeContents(doc.body);
  range.setEnd(node, offset);
  return range.toString().length;
}

function selectionPin(doc, fileId) {
  const selection = doc.getSelection();
  const text = selection?.toString().trim();
  if (!text || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const start = textOffset(doc, range.startContainer, range.startOffset);
  const end = textOffset(doc, range.endContainer, range.endOffset);
  const overlap = [...doc.querySelectorAll('[data-block]')]
    .filter(node => range.intersectsNode(node) && node.textContent.length)
    .map(node => node.dataset.block);
  // DOM ranges may intersect a block at a boundary without selecting its text.
  for (const edge of new Set([overlap[0], overlap.at(-1)])) {
    if (edge === undefined) continue;
    const block = doc.querySelector('[data-block="' + edge + '"]');
    const blockStart = textOffset(doc, block, 0);
    if (start >= blockStart + block.textContent.length || end <= blockStart) {
      overlap.splice(overlap.indexOf(edge), 1);
    }
  }
  const blocks = files.get(fileId).blocks;
  const first = Number(overlap[0]);
  const last = Number(overlap.at(-1));
  return {
    fileId, start, end, overlap, text,
    input: context(text, blocks[first]?.heading, blocks[first - 1]?.text, blocks[last + 1]?.text),
  };
}

function paintPin() {
  const doc = viewer.contentDocument;
  const win = viewer.contentWindow;
  const highlights = win?.CSS?.highlights;
  if (!highlights || !doc?.body) return;
  highlights.delete('pinned');
  if (!pin || pin.fileId !== active?.fileId) return;
  const range = doc.createRange();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let started = false;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const next = offset + node.length;
    if (!started && pin.start < next) {
      range.setStart(node, pin.start - offset);
      started = true;
    }
    if (started && pin.end <= next) {
      range.setEnd(node, pin.end - offset);
      highlights.set('pinned', new win.Highlight(range));
      break;
    }
    offset = next;
  }
}

function hideMenu() { $('menu').hidden = true; }

function showMenu(label, x, y, action) {
  const menu = $('menu');
  menu.textContent = label;
  menu.onclick = () => { hideMenu(); action(); };
  menu.hidden = false;
  menu.style.left = Math.max(0, Math.min(x, innerWidth - menu.offsetWidth - 4)) + 'px';
  menu.style.top = Math.max(0, Math.min(y, innerHeight - menu.offsetHeight - 4)) + 'px';
  menu.focus();
}

function setPin(value) {
  pin = value;
  $('related').hidden = !value;
  $('pin').textContent = value?.text ?? '';
  viewer.contentDocument?.getSelection()?.removeAllRanges();
  paintPin();
  search();
}

function embed(texts) {
  if (!worker) {
    worker = new Worker('./vectorizer.js', { type: 'module' });
    worker.onmessage = ({ data }) => {
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.vectors);
    };
    worker.onerror = event => {
      for (const request of pending.values()) request.reject(new Error(event.message || 'Worker failed'));
      pending.clear();
      worker.terminate();
      worker = undefined;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++modelRequest;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, texts });
  });
}

async function search() {
  const revision = ++searchRevision;
  const output = $('results');
  output.replaceChildren();
  if (!pin) return;
  const selected = pin;
  const snapshot = index;
  if (!snapshot.rows.length) {
    output.textContent = 'Run the vectorizer to find related passages.';
    return;
  }
  output.textContent = 'Finding related passages…';
  try {
    const [query] = await embed([selected.input]);
    if (revision !== searchRevision) return;
    const [current, others] = rank(snapshot.rows, selected, query);
    output.replaceChildren();
    drawResults('Current file', current);
    drawResults('Other workspace files', others, true);
  } catch (error) {
    if (revision === searchRevision) output.textContent = 'Search failed. ' + error.message;
  }
}

function drawResults(title, results, groupByFile = false) {
  const output = $('results');
  const heading = document.createElement('h3');
  heading.textContent = title;
  output.append(heading);
  if (!results.length) output.append('No matches');
  const groups = new Map();
  for (const match of results) {
    if (!groups.has(match.fileId)) {
      const group = document.createElement('div');
      groups.set(match.fileId, group);
      if (groupByFile) {
        const label = document.createElement('p');
        label.className = 'group';
        label.textContent = files.get(match.fileId)?.name;
        group.append(label);
      }
      output.append(group);
    }
    const hit = button('', () => openFile(match.fileId, match.key), 'hit');
    const score = document.createElement('span');
    score.className = 'score';
    score.textContent = Math.round(match.score * 100) + '% similarity';
    score.title = 'Cosine similarity between normalized embeddings';
    hit.append(score, match.text.length > 155 ? match.text.slice(0, 155) + '…' : match.text);
    hit.oncontextmenu = event => {
      event.preventDefault();
      showMenu('Open in new tab', event.clientX, event.clientY,
        () => openFile(match.fileId, match.key, true));
    };
    groups.get(match.fileId).append(hit);
  }
}

async function run() {
  if (busy || !files.size) return;
  busy = true;
  const snapshot = [...files.values()];
  const rows = [];
  for (const file of snapshot) {
    file.blocks.forEach((block, i, blocks) => rows.push({
      ...block, fileId: file.id,
      input: context(block.text, block.heading, blocks[i - 1]?.text, blocks[i + 1]?.text),
    }));
  }
  status('Loading embedding model…');
  let failure;
  try {
    for (let i = 0; i < rows.length; i += 12) {
      const batch = rows.slice(i, i + 12);
      const vectors = await embed(batch.map(row => row.input));
      batch.forEach((row, j) => {
        row.vector = new Float32Array(vectors[j]);
        delete row.input;
      });
      status('Indexed ' + Math.min(i + batch.length, rows.length) + ' of ' + rows.length + ' passages…');
    }
    const next = { rows, fileIds: snapshot.map(file => file.id) };
    await storage('state', 'put', next, 'index');
    index = next;
    if (!rows.length) failure = 'No readable passages found';
    await search();
  } catch (error) {
    failure = 'Indexing failed. ' + error.message;
  } finally {
    busy = false;
    status(failure);
  }
}

async function importFiles(items) {
  await initialized;
  if (!ready) return;
  let opened = false;
  let skipped = 0;
  try {
    for (const item of items) {
      if (!/\.html?$/i.test(item.name) && item.type !== 'text/html') {
        skipped++;
        continue;
      }
      const html = await item.text();
      const file = { id: crypto.randomUUID(), name: item.name, html, ...documentPage(html) };
      await storage('files', 'put', file);
      files.set(file.id, file);
      if (!opened) {
        openFile(file.id);
        opened = true;
      }
    }
    drawNavigation();
    if (!busy) status(skipped ? 'Skipped ' + skipped + ' non-HTML files' : undefined);
  } catch (error) {
    drawNavigation();
    status('Import stopped. ' + error.message);
  }
}

$('import').onclick = $('empty-import').onclick = () => $('files').click();
$('files').onchange = event => {
  const items = [...event.target.files];
  event.target.value = '';
  importFiles(items);
};
$('run').onclick = run;
$('clear').onclick = () => setPin(undefined);
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => {
  event.preventDefault();
  importFiles([...event.dataTransfer.files]);
});
document.addEventListener('keydown', event => { if (event.key === 'Escape') hideMenu(); });
document.addEventListener('pointerdown', event => { if (event.target !== $('menu')) hideMenu(); });

const initialized = (async () => {
  try {
    const [savedFiles, savedIndex] = await Promise.all([
      storage('files', 'getAll'), storage('state', 'get', 'index'),
    ]);
    for (const file of savedFiles) files.set(file.id, file);
    if (savedIndex) index = savedIndex;
    ready = true;
    drawNavigation();
    status();
  } catch (error) {
    status('Browser storage unavailable. ' + error.message);
  }
})();
