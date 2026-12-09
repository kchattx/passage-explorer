import { documentPage, unitSelector } from './documents.js';
import { context, rank } from './ranking.js';
import { examples } from './examples.js?v=references-1';
import { convertImport, importFormat } from './import-formats.js?v=text-1';
import { defaultEmbedder, embedders } from './embedders.js';

const $ = id => document.getElementById(id);
const viewer = $('viewer');
const files = new Map();
const tabs = [];
let active;
let pin;
let index = { rows: [], fileIds: [], embedder: defaultEmbedder, granularity: 'passages' };
let selectedEmbedder = defaultEmbedder;
let granularity = 'passages';
let matches = [];
let visibleCounts = [];
const pageSize = 5;
let busy = false;
let ready = false;
let loadingExamples = false;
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

function indexForFiles(snapshot, ids) {
  return {
    ...snapshot,
    rows: snapshot.rows.filter(row => ids.has(row.fileId)),
    fileIds: snapshot.fileIds.filter(id => ids.has(id)),
  };
}

async function writeWorkspace(update) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['files', 'state'], 'readwrite');
    const documents = tx.objectStore('files');
    const state = tx.objectStore('state');
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
    update(documents, state, value => { result = value; });
  });
}

async function removeFile(id, control) {
  control.disabled = true;
  try {
    await writeWorkspace((documents, state) => {
      documents.delete(id);
      const request = state.get('index');
      request.onsuccess = () => {
        const previous = request.result;
        if (!previous?.fileIds.includes(id)) return;
        state.put(indexForFiles(previous, new Set(previous.fileIds.filter(fileId => fileId !== id))), 'index');
      };
    });
    files.delete(id);
    index = indexForFiles(index, new Set(files.keys()));
    const previousTab = tabs.indexOf(active);
    for (let i = tabs.length - 1; i >= 0; i--) {
      if (tabs[i].fileId === id) tabs.splice(i, 1);
    }
    hideMenu();
    if (active?.fileId === id) activate(tabs[Math.min(previousTab, tabs.length - 1)]);
    else drawNavigation();
    if (pin?.fileId === id) setPin(undefined);
    else search();
    if (!busy) status();
    else $('examples').disabled = loadingExamples || examples.every(file => files.has(file.id));
  } catch (error) {
    control.disabled = false;
    status('Could not remove file. ' + error.message);
  }
}

function status(message) {
  $('status').removeAttribute('title');
  const newFiles = [...files.keys()].some(id => !index.fileIds.includes(id));
  $('status').textContent = message ?? (index.rows.length
    ? index.rows.length + ' indexed ' + index.granularity + ' · ' + embedders[index.embedder].name +
      (newFiles ? ' · New files waiting to be indexed' : '') +
      (index.embedder !== selectedEmbedder || index.granularity !== granularity ? ' · Rerun to apply settings' : '')
    : 'No index yet');
  $('run').disabled = busy || !ready || !files.size;
  $('examples').disabled = !ready || loadingExamples || examples.every(file => files.has(file.id));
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
    const entry = document.createElement('div');
    entry.className = 'file-entry';
    const remove = button('', () => removeFile(file.id, remove), 'file-remove');
    remove.title = 'Remove ' + file.name;
    remove.setAttribute('aria-label', remove.title);
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5"/></svg>';
    entry.append(row, remove);
    return entry;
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
  if (!files.has(fileId)) return;
  let tab = !newTab && (active?.fileId === fileId ? active : tabs.find(item => item.fileId === fileId));
  if (!tab) {
    tab = { fileId, scroll: 0 };
    tabs.push(tab);
  }
  activate(tab, key);
}

function prepareFile(file) {
  if (!file.sentences) Object.assign(file, documentPage(file.html));
  return file;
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
    const highlights = doc.createElement('style');
    highlights.textContent = '[data-related]{background:#deebff;box-shadow:0 0 0 3px #deebff}' +
      '[data-jump]{background:#deebff;outline:2px solid #749cde}';
    doc.head.append(highlights);
    doc.scrollingElement.scrollTop = tab.scroll;
    if (key !== undefined) {
      const targets = [...doc.querySelectorAll(unitSelector)]
        .filter(node => (node.dataset.sentence ?? node.dataset.block) === key);
      for (const target of targets) target.setAttribute('data-jump', '');
      targets[0]?.scrollIntoView({ block: 'center' });
    }
    paintPin();
    paintMatches();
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
  if (tab) viewer.srcdoc = prepareFile(files.get(tab.fileId)).page;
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
  const overlap = new Set();
  if (start < end) {
    for (const node of doc.querySelectorAll(unitSelector)) {
      if (!range.intersectsNode(node)) continue;
      const atStart = node.contains(range.startContainer);
      const atEnd = node.contains(range.endContainer);
      if (atStart || atEnd) {
        const nodeStart = textOffset(doc, node, 0);
        if (nodeStart >= end || nodeStart + node.textContent.length <= start) continue;
      }
      overlap.add(node.dataset.sentence ?? node.dataset.block);
    }
  }
  return { fileId, start, end, overlap: [...overlap], text };
}

function paintPin() {
  const doc = viewer.contentDocument;
  const win = viewer.contentWindow;
  const highlights = win?.CSS?.highlights;
  if (!highlights || !doc?.body) return;
  highlights.delete('pinned');
  if (!pin?.fileId || pin.fileId !== active?.fileId) return;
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

function paintMatches() {
  const doc = viewer.contentDocument;
  if (!doc?.body) return;
  const keys = new Set(matches.flatMap((bucket, i) => bucket.slice(0, visibleCounts[i])
    .filter(match => match.fileId === active?.fileId)
    .map(match => match.key)));
  for (const node of doc.querySelectorAll(unitSelector)) {
    node.toggleAttribute('data-related', keys.has(node.dataset.sentence ?? node.dataset.block));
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

function embed(texts, embedder, query = false) {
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
    worker.postMessage({ id, texts, embedder, query });
  });
}

async function search() {
  const revision = ++searchRevision;
  const output = $('results');
  matches = [];
  visibleCounts = [pageSize, pageSize];
  output.replaceChildren();
  paintMatches();
  if (!pin) return;
  const selected = pin;
  const snapshot = index;
  if (!snapshot.rows.length) {
    output.textContent = 'Run the vectorizer to find related passages.';
    return;
  }
  output.textContent = 'Finding related passages…';
  try {
    let input = selected.text;
    if (selected.fileId && embedders[snapshot.embedder].model) {
      const file = prepareFile(files.get(selected.fileId));
      const units = snapshot.granularity === 'sentences' ? file.sentences : file.blocks;
      const overlapping = new Set(selected.overlap);
      const first = units.findIndex(unit => overlapping.has(unit.key));
      const last = units.findLastIndex(unit => overlapping.has(unit.key));
      input = context(input, units[first]?.heading, units[first - 1]?.text, last < 0 ? undefined : units[last + 1]?.text);
    }
    const [query] = await embed([input], snapshot.embedder, true);
    if (revision !== searchRevision) return;
    matches = rank(snapshot.rows, selected, query);
    drawMatchLists();
  } catch (error) {
    if (revision === searchRevision) output.textContent = 'Search failed. ' + error.message;
  }
}

function drawMatchLists() {
  $('results').replaceChildren();
  if (pin.fileId) drawResults('Current file', 0);
  drawResults(pin.fileId ? 'Other workspace files' : 'Workspace results', 1);
  paintMatches();
}

function drawResults(title, section) {
  const groupByFile = section === 1;
  const results = matches[section];
  const output = $('results');
  const heading = document.createElement('h3');
  heading.textContent = title;
  output.append(heading);
  if (!results.length) output.append('No matches');
  const groups = new Map();
  for (const match of results.slice(0, visibleCounts[section])) {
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
  if (visibleCounts[section] < results.length) {
    const more = button('See More', () => {
      visibleCounts[section] += pageSize;
      drawMatchLists();
      document.getElementById('more-' + section)?.focus();
    }, 'more');
    more.id = 'more-' + section;
    more.setAttribute('aria-label', 'See More · ' + title);
    output.append(more);
  }
}

async function run() {
  if (busy || !files.size) return;
  busy = true;
  const snapshot = [...files.values()];
  const embedder = selectedEmbedder;
  const config = embedders[embedder];
  const unit = granularity;
  const rows = [];
  for (const file of snapshot) {
    prepareFile(file);
    const units = unit === 'sentences' ? file.sentences : file.blocks;
    units.forEach((block, i, blocks) => rows.push({
      ...block, fileId: file.id,
      input: config.model ? context(block.text, block.heading, blocks[i - 1]?.text, blocks[i + 1]?.text) : block.text,
    }));
  }
  status('Starting ' + config.name + '…');
  let failure;
  try {
    for (let i = 0; i < rows.length; i += 12) {
      const batch = rows.slice(i, i + 12);
      const vectors = await embed(batch.map(row => row.input), embedder);
      batch.forEach((row, j) => {
        row.vector = vectors[j];
        delete row.input;
      });
      status('Indexed ' + Math.min(i + batch.length, rows.length) + ' of ' + rows.length + ' ' + unit + '…');
    }
    const next = await writeWorkspace((documents, state, complete) => {
      const request = documents.getAllKeys();
      request.onsuccess = () => {
        const saved = indexForFiles({ rows, fileIds: snapshot.map(file => file.id), embedder, granularity: unit }, new Set(request.result));
        state.put(saved, 'index');
        complete(saved);
      };
    });
    index = indexForFiles(next, new Set(files.keys()));
    if (!index.rows.length && files.size) failure = 'No readable passages found';
    await search();
  } catch (error) {
    failure = 'Indexing failed. ' + error.message;
  } finally {
    busy = false;
    status(failure);
  }
}

async function addDocument(id, name, html) {
  const file = { id, name, html, ...documentPage(html) };
  await storage('files', 'put', file);
  files.set(id, file);
}

async function loadExamples() {
  if (!ready || loadingExamples) return;
  loadingExamples = true;
  $('examples').disabled = true;
  let firstAdded;
  let failure;
  try {
    for (const example of examples) {
      if (files.has(example.id)) continue;
      await addDocument(example.id, example.name, example.html);
      firstAdded ??= example.id;
    }
  } catch (error) {
    failure = 'Could not load examples. ' + error.message;
  } finally {
    loadingExamples = false;
    if (firstAdded && !active) openFile(firstAdded);
    else drawNavigation();
    if (failure || !busy) status(failure);
    else $('examples').disabled = examples.every(file => files.has(file.id));
  }
}

async function importFiles(items) {
  await initialized;
  if (!ready || !items.length) return;
  let opened = false;
  const failures = [];
  for (const item of items) {
    const format = importFormat(item);
    if (!format) {
      failures.push(item.name + ' · unsupported file type');
      continue;
    }
    try {
      if (!busy && format !== 'html') status('Converting ' + item.name + '…');
      const { name, html } = await convertImport(item, format, (page, total) => {
        if (!busy) status('Reading ' + item.name + ' · page ' + page + ' of ' + total);
      });
      const id = crypto.randomUUID();
      await addDocument(id, name, html);
      if (!opened) {
        openFile(id);
        opened = true;
      } else {
        drawNavigation();
      }
    } catch (error) {
      failures.push(item.name + ' · ' + error.message);
    }
  }
  if (failures.length) {
    status('Could not import ' + failures[0] + (failures.length > 1 ? ' · ' + (failures.length - 1) + ' more failed' : ''));
    $('status').title = failures.join('\n');
  } else if (!busy) status();
}

$('import').onclick = $('empty-import').onclick = () => $('files').click();
$('files').onchange = event => {
  const items = [...event.target.files];
  event.target.value = '';
  importFiles(items);
};
$('run').onclick = run;
$('examples').onclick = loadExamples;
$('settings').onclick = () => $('settings-dialog').showModal();
for (const [id, config] of Object.entries(embedders)) {
  $('embedder').add(new Option(config.name, id));
}
function showSettings() {
  $('granularity').value = granularity;
  $('embedder').value = selectedEmbedder;
  $('embedder-description').textContent = embedders[selectedEmbedder].description;
}
showSettings();
function saveSetting(id, getValue, setValue) {
  $(id).onchange = async event => {
    const choice = event.target.value;
    await initialized;
    const previous = getValue();
    setValue(choice);
    showSettings();
    if (!busy) status();
    try {
      await storage('state', 'put', choice, id);
    } catch (error) {
      if (getValue() === choice) {
        setValue(previous);
        showSettings();
      }
      status('Could not save settings. ' + error.message);
    }
  };
}
saveSetting('embedder', () => selectedEmbedder, value => { selectedEmbedder = value; });
saveSetting('granularity', () => granularity, value => { granularity = value; });
$('query-form').onsubmit = async event => {
  event.preventDefault();
  const text = $('query').value.trim();
  if (!text) {
    $('query').focus();
    return;
  }
  await initialized;
  if (ready) setPin({ text, overlap: [] });
};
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
    const [savedFiles, savedIndex, savedEmbedder, savedGranularity] = await Promise.all([
      storage('files', 'getAll'), storage('state', 'get', 'index'), storage('state', 'get', 'embedder'),
      storage('state', 'get', 'granularity'),
    ]);
    for (const file of savedFiles) files.set(file.id, file);
    if (savedIndex) index = indexForFiles({
      ...savedIndex, granularity: savedIndex.granularity === 'sentences' ? 'sentences' : 'passages',
      embedder: Object.hasOwn(embedders, savedIndex.embedder) ? savedIndex.embedder : defaultEmbedder,
    }, new Set(files.keys()));
    if (Object.hasOwn(embedders, savedEmbedder)) selectedEmbedder = savedEmbedder;
    if (savedGranularity === 'sentences') granularity = savedGranularity;
    showSettings();
    ready = true;
    drawNavigation();
    status();
  } catch (error) {
    status('Browser storage unavailable. ' + error.message);
  }
})();
