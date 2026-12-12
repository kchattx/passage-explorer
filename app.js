import { documentPage, unitSelector } from './documents.js?v=full-reference-1';
import { context, rank } from './ranking.js';
import { referenceBooks, referenceJson, referencePageSize, renderReference } from './references.js?v=download-progress-1';
const examples = referenceBooks;
import { convertImport, importFormat } from './import-formats.js?v=text-1';
import { defaultEmbedder, embedders } from './embedders.js';
import { emptyIndex, parseBackup, serializeBackup } from './workspace-backup.js';

const $ = id => document.getElementById(id);
const viewer = $('viewer');
const files = new Map();
const tabs = [];
let active;
let pin;
let index = emptyIndex();
let restoring = false;
let pendingWorkspaceWrites = 0;
let selectedEmbedder = defaultEmbedder;
let granularity = 'sentences';
let referenceWorker;
let referenceSearchId = 0;
const referenceRequests = new Map();
let localMatches = [];
let referenceTotals = [0, 0];
let referenceSearchActive = false;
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

function storedIndex(snapshot, ids) {
  return indexForFiles({
    ...snapshot,
    granularity: snapshot.granularity === 'sentences' ? 'sentences' : 'passages',
    embedder: Object.hasOwn(embedders, snapshot.embedder) ? snapshot.embedder : defaultEmbedder,
  }, ids);
}

async function workspaceTransaction(mode, update) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['files', 'state'], mode);
    const documents = tx.objectStore('files');
    const state = tx.objectStore('state');
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
    try {
      update(documents, state, value => { result = value; });
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

async function removeFile(id, control) {
  if (restoring) return;
  pendingWorkspaceWrites++;
  control.disabled = true;
  try {
    await workspaceTransaction('readwrite', (documents, state) => {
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
  } finally {
    pendingWorkspaceWrites--;
  }
}

function status(message) {
  $('status').removeAttribute('title');
  const newFiles = [...files.values()].some(file => !file.parts && !index.fileIds.includes(file.id));
  $('status').textContent = message ?? (index.rows.length
    ? index.rows.length + ' indexed ' + index.granularity + ' · ' + embedders[index.embedder].name +
      (newFiles ? ' · New files waiting to be indexed' : '') +
      (index.embedder !== selectedEmbedder || index.granularity !== granularity ? ' · Rerun to apply settings' : '')
    : loadedBooks().length ? 'Reference books loaded · Prebuilt sentence indexes' : 'No index yet');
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

const workspace = document.querySelector('main');
const viewButtons = [...$('mobile-views').querySelectorAll('button[data-view]')];
function showView(view) {
  workspace.dataset.view = view;
  for (const control of viewButtons) {
    control.setAttribute('aria-pressed', String(control.dataset.view === view));
  }
  hideMenu();
}
for (const control of viewButtons) control.onclick = () => showView(control.dataset.view);

const pinSelectionButton = $('pin-selection');
let touchPin;
pinSelectionButton.onpointerdown = event => {
  touchPin = active && selectionPin(viewer.contentDocument, active.fileId);
  if (touchPin) event.preventDefault();
};
pinSelectionButton.onclick = () => {
  const selected = touchPin ?? (active && selectionPin(viewer.contentDocument, active.fileId));
  touchPin = undefined;
  if (selected) setPin(selected);
};

function openFile(fileId, key, newTab = false) {
  const file = files.get(fileId);
  if (!file) return;
  let tab = !newTab && (active?.fileId === fileId ? active : tabs.find(item => item.fileId === fileId));
  if (!tab) {
    tab = { fileId, scroll: 0 };
    tabs.push(tab);
  }
  if (file.parts && key) {
    const [part, row] = key.split(':');
    const page = Math.floor(Number(row) / referencePageSize);
    if (tab.part !== part || tab.page !== page) tab.scroll = 0;
    Object.assign(tab, { part, page });
  }
  showView('document');
  activate(tab, key);
}

function prepareFile(file) {
  if (!file.sentences) Object.assign(file, documentPage(file.html));
  return file;
}

function activate(tab, key) {
  hideMenu();
  touchPin = undefined;
  pinSelectionButton.hidden = true;
  if (active) active.scroll = viewer.contentDocument?.scrollingElement?.scrollTop ?? active.scroll;
  active = tab;
  drawNavigation();
  viewer.hidden = !tab;
  $('empty').hidden = Boolean(tab);
  const revision = ++renderRevision;
  $('reference-nav').hidden = true;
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
    doc.addEventListener('selectionchange', () => {
      if (revision !== renderRevision) return;
      pinSelectionButton.hidden = !doc.getSelection()?.toString().trim();
    });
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
  if (!tab) {
    viewer.removeAttribute('srcdoc');
    return;
  }
  const file = files.get(tab.fileId);
  if (!file.parts) {
    viewer.srcdoc = prepareFile(file).page;
    return;
  }
  const part = tab.part ?? file.parts[0];
  const page = tab.page ?? 0;
  Object.assign(tab, { part, page });
  viewer.hidden = true;
  renderReference(file, part, page).then(content => {
    if (revision !== renderRevision) return;
    tab.reference = content;
    viewer.hidden = false;
    viewer.srcdoc = content.page;
    showReferenceNavigation(tab, file);
  }).catch(error => {
    if (revision === renderRevision) status(error.message);
  });
}

function showReferenceNavigation(tab, file) {
  const partIndex = file.parts.indexOf(tab.part);
  $('reference-nav').hidden = false;
  $('reference-location').textContent =
    (file.parts.length > 1 ? 'Part ' + (partIndex + 1) + ' of ' + file.parts.length + ' · ' : '') +
    'Page ' + (tab.page + 1) + ' of ' + tab.reference.pages;
  $('reference-prev').disabled = partIndex === 0 && tab.page === 0;
  $('reference-next').disabled = partIndex === file.parts.length - 1 && tab.page + 1 === tab.reference.pages;
}

async function turnReferencePage(direction) {
  const tab = active;
  const file = files.get(tab?.fileId);
  if (!file?.parts || !tab.reference) return;
  try {
    let { part, page } = tab;
    page += direction;
    if (page < 0 || page >= tab.reference.pages) {
      part = file.parts[file.parts.indexOf(part) + direction];
      if (!part) return;
      const manifest = await referenceJson('manifest.json');
      page = direction < 0 ? manifest[part].pages - 1 : 0;
    }
    if (active !== tab) return;
    Object.assign(tab, { part, page });
    activate(tab, part + ':' + page * referencePageSize);
  } catch (error) {
    status(error.message);
  }
}
$('reference-prev').onclick = () => turnReferencePage(-1);
$('reference-next').onclick = () => turnReferencePage(1);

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
  return { fileId, start, end, overlap: [...overlap], text, location: active?.reference && active.part + ':' + active.page,
    units: active?.reference?.sentences };
}

function paintPin() {
  const doc = viewer.contentDocument;
  const win = viewer.contentWindow;
  const highlights = win?.CSS?.highlights;
  if (!highlights || !doc?.body) return;
  highlights.delete('pinned');
  if (!pin?.fileId || pin.fileId !== active?.fileId ||
      (pin.location && pin.location !== active.part + ':' + active.page)) return;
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

function setPin(value, options) {
  pin = value;
  $('related').toggleAttribute('data-empty', !value);
  $('related-empty').hidden = Boolean(value);
  $('clear').hidden = !value;
  $('pin').hidden = !value;
  if (value) showView('related');
  $('pin').textContent = value?.text ?? '';
  viewer.contentDocument?.getSelection()?.removeAllRanges();
  paintPin();
  return search(options);
}

function setSearchProgress(progress, model) {
  const panel = $('search-progress');
  panel.hidden = !progress;
  if (!progress) return;
  const bar = $('search-progress-bar');
  const label = $('search-progress-label');
  const stage = progress.stage === 'index' ? 'reference index' : 'model weights';
  const action = progress.stage === 'index' || progress.loaded > 0 ? 'Downloading' : 'Preparing';
  label.textContent = action + ' ' + embedders[model].name + ' ' + stage;
  if (progress.total > 0) {
    bar.max = progress.total;
    bar.value = Math.min(progress.loaded, progress.total);
    const mb = bytes => (bytes / 1000000).toFixed(1);
    label.textContent += ' · ' + mb(progress.loaded) + ' / ' + mb(progress.total) + ' MB';
  } else {
    bar.removeAttribute('value');
  }
}

function embed(texts, embedder, query = false, onProgress) {
  if (!worker) {
    worker = new Worker('./vectorizer.js?v=download-progress-1', { type: 'module' });
    worker.onmessage = ({ data }) => {
      const request = pending.get(data.id);
      if (!request) return;
      if (data.progress) {
        request.onProgress?.(data.progress);
        return;
      }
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
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, texts, embedder, query });
  });
}

function loadedBooks() {
  return [...files.values()].filter(file => file.parts);
}

function queryReferences(data, onProgress) {
  if (!referenceWorker) {
    referenceWorker = new Worker('./reference-worker.js?v=download-progress-1', { type: 'module' });
    referenceWorker.onmessage = ({ data: response }) => {
      const request = referenceRequests.get(response.id);
      if (!request) return;
      if (response.progress) {
        request.onProgress?.(response.progress);
        return;
      }
      referenceRequests.delete(response.id);
      if (response.error) request.reject(new Error(response.error));
      else request.resolve(response);
    };
    referenceWorker.onerror = () => {
      for (const request of referenceRequests.values()) request.reject(new Error('Reference search worker failed.'));
      referenceRequests.clear();
      referenceWorker.terminate();
      referenceWorker = undefined;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++referenceSearchId;
    referenceRequests.set(id, { resolve, reject, onProgress });
    referenceWorker.postMessage({ ...data, id });
  });
}

function mergeMatches(referenceMatches) {
  matches = localMatches.map((bucket, i) =>
    bucket.slice(0, visibleCounts[i]).concat(referenceMatches[i]).sort((a, b) => b.score - a.score));
}

async function search({ demo = false } = {}) {
  const revision = ++searchRevision;
  setSearchProgress();
  const output = $('results');
  matches = [];
  visibleCounts = [pageSize, pageSize];
  output.replaceChildren();
  paintMatches();
  if (!pin) return;
  const selected = pin;
  const snapshot = index;
  const books = loadedBooks();
  const useReference = books.length && (demo || (granularity === 'sentences' && embedders[selectedEmbedder].model));
  const model = demo ? defaultEmbedder : useReference ? selectedEmbedder : snapshot.embedder;
  const onProgress = progress => {
    if (revision === searchRevision) setSearchProgress(progress, model);
  };
  const localRows = demo || (useReference && (snapshot.embedder !== model || snapshot.granularity !== 'sentences'))
    ? [] : snapshot.rows;
  if (!localRows.length && !useReference) {
    output.textContent = books.length
      ? 'Choose Sentences and MiniLM or BGE Small to search the reference books.'
      : 'Run the vectorizer to find related passages.';
    return;
  }
  output.textContent = useReference ? 'Searching the reference indexes…' : 'Finding related passages…';
  try {
    let input = selected.text;
    if (selected.fileId && embedders[model].model) {
      const file = files.get(selected.fileId);
      if (file) {
        const units = selected.units ?? ((useReference || snapshot.granularity === 'sentences')
          ? prepareFile(file).sentences : prepareFile(file).blocks);
        const overlapping = new Set(selected.overlap);
        const first = units.findIndex(unit => overlapping.has(unit.key));
        const last = units.findLastIndex(unit => overlapping.has(unit.key));
        input = context(input, units[first]?.heading, units[first - 1]?.text, last < 0 ? undefined : units[last + 1]?.text);
      }
    }
    const [query] = await embed([input], model, true, onProgress);
    if (revision !== searchRevision) return;
    setSearchProgress();
    const result = useReference
      ? await queryReferences({ books, model, pin: { fileId: selected.fileId, overlap: selected.overlap }, query, counts: visibleCounts }, onProgress)
      : { results: [[], []], totals: [0, 0] };
    if (revision !== searchRevision) return;
    localMatches = rank(localRows, selected, query);
    referenceTotals = result.totals;
    referenceSearchActive = Boolean(useReference);
    mergeMatches(result.results);
    drawMatchLists();
    return matches[1][0];
  } catch (error) {
    if (revision === searchRevision) output.textContent = 'Search failed. ' + error.message;
  } finally {
    if (revision === searchRevision) setSearchProgress();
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
  if (visibleCounts[section] < localMatches[section].length + referenceTotals[section]) {
    const more = button('See More', async () => {
      more.disabled = true;
      const revision = searchRevision;
      visibleCounts[section] += pageSize;
      try {
        const result = referenceSearchActive
          ? await queryReferences({ counts: visibleCounts }) : { results: [[], []] };
        if (revision !== searchRevision) return;
        mergeMatches(result.results);
        drawMatchLists();
        document.getElementById('more-' + section)?.focus();
      } catch (error) {
        if (revision !== searchRevision) return;
        visibleCounts[section] -= pageSize;
        status(error.message);
        more.disabled = false;
      }
    }, 'more');
    more.id = 'more-' + section;
    more.setAttribute('aria-label', 'See More · ' + title);
    output.append(more);
  }
}

async function run() {
  if (restoring || busy || !files.size) return;
  busy = true;
  const snapshot = [...files.values()].filter(file => !file.parts);
  if (!snapshot.length) {
    busy = false;
    status();
    await search();
    return;
  }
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
    const next = await workspaceTransaction('readwrite', (documents, state, complete) => {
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

async function loadExamples(refreshSearch = true) {
  if (!ready || restoring || loadingExamples) return;
  loadingExamples = true;
  $('examples').disabled = true;
  let firstAdded;
  let failure;
  try {
    await referenceJson('manifest.json');
    for (const example of examples) {
      if (files.has(example.id)) continue;
      await storage('files', 'put', example);
      files.set(example.id, example);
      firstAdded ??= example.id;
    }
    if (pin && refreshSearch) search();
    return true;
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
  if (!ready || restoring || !items.length) return;
  pendingWorkspaceWrites++;
  try {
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
  } finally {
    pendingWorkspaceWrites--;
  }
}

$('import').onclick = $('empty-import').onclick = () => $('files').click();
$('files').onchange = event => {
  const items = [...event.target.files];
  event.target.value = '';
  importFiles(items);
};
$('run').onclick = run;
$('examples').onclick = () => loadExamples();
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
    const activePin = pin;
    await initialized;
    if (restoring) return;
    pendingWorkspaceWrites++;
    const previous = getValue();
    setValue(choice);
    showSettings();
    if (!busy) status();
    try {
      await storage('state', 'put', choice, id);
      if (activePin && activePin === pin && loadedBooks().length) search();
    } catch (error) {
      if (getValue() === choice) {
        setValue(previous);
        showSettings();
      }
      status('Could not save settings. ' + error.message);
    } finally {
      pendingWorkspaceWrites--;
    }
  };
}
saveSetting('embedder', () => selectedEmbedder, value => { selectedEmbedder = value; });
saveSetting('granularity', () => granularity, value => { granularity = value; });
function backupStatus(id, message) {
  $(id).hidden = !message;
  $(id).textContent = message ?? '';
}

function readBackupState() {
  // Capture documents and settings in one read so the export cannot mix revisions.
  return workspaceTransaction('readonly', (documents, state, finish) => {
    const savedFiles = documents.getAll();
    const savedIndex = state.get('index');
    const savedEmbedder = state.get('embedder');
    const savedGranularity = state.get('granularity');
    savedGranularity.onsuccess = () => finish({
      files: savedFiles.result,
      index: savedIndex.result
        ? storedIndex(savedIndex.result, new Set(savedFiles.result.map(file => file.id)))
        : emptyIndex(),
      embedder: Object.hasOwn(embedders, savedEmbedder.result) ? savedEmbedder.result : defaultEmbedder,
      granularity: savedGranularity.result === 'passages' ? 'passages' : 'sentences',
    });
  });
}

$('export-workspace').onclick = async () => {
  await initialized;
  const control = $('export-workspace');
  control.disabled = true;
  try {
    const backup = serializeBackup(await readBackupState());
    const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
    const download = document.createElement('a');
    download.href = url;
    download.download = 'passage-explorer-workspace.json';
    document.body.append(download);
    download.click();
    download.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    backupStatus('backup-status', 'Workspace backup prepared.');
  } catch (error) {
    backupStatus('backup-status', 'Export failed. ' + error.message);
  } finally {
    control.disabled = false;
  }
};

const restoreDialog = $('restore-dialog');
let pendingBackup;
$('restore-workspace').onclick = () => $('workspace-file').click();
$('workspace-file').onchange = async event => {
  const input = event.target;
  const [file] = input.files;
  input.value = '';
  if (!file) return;
  $('restore-workspace').disabled = true;
  backupStatus('backup-status', 'Checking the workspace file…');
  try {
    pendingBackup = parseBackup(await file.text());
    const { files: savedFiles, index: savedIndex } = pendingBackup;
    $('restore-summary').textContent = file.name + ' · ' + savedFiles.length + ' documents · ' +
      savedIndex.rows.length + ' saved embeddings';
    backupStatus('backup-status');
    backupStatus('restore-status');
    $('settings-dialog').close();
    restoreDialog.showModal();
  } catch (error) {
    backupStatus('backup-status', 'Import failed. ' + error.message);
  } finally {
    $('restore-workspace').disabled = false;
  }
};

restoreDialog.onclose = () => { pendingBackup = undefined; };
restoreDialog.oncancel = event => { if (restoring) event.preventDefault(); };
restoreDialog.querySelector('form').onsubmit = async event => {
  if (event.submitter !== $('confirm-restore')) return;
  event.preventDefault();
  if (!pendingBackup || restoring) return;
  if (busy || loadingExamples || pendingWorkspaceWrites) {
    backupStatus('restore-status', 'Wait for the current workspace operation to finish, then try again.');
    return;
  }

  const backup = pendingBackup;
  restoring = true;
  $('confirm-restore').disabled = $('cancel-restore').disabled = true;
  backupStatus('restore-status', 'Restoring the workspace…');
  try {
    // IndexedDB commits this whole replacement or rolls it back.
    await workspaceTransaction('readwrite', (documents, state) => {
      documents.clear();
      for (const file of backup.files) documents.put(file);
      state.put(backup.index, 'index');
      state.put(backup.embedder, 'embedder');
      state.put(backup.granularity, 'granularity');
    });

    files.clear();
    for (const file of backup.files) files.set(file.id, file);
    index = backup.index;
    selectedEmbedder = backup.embedder;
    granularity = backup.granularity;
    tabs.length = 0;
    setPin(undefined);
    $('query').value = '';
    activate(undefined);
    showSettings();
    showView(backup.files.length ? 'files' : 'document');
    status('Workspace restored · ' + backup.files.length + ' documents · ' + index.rows.length + ' embeddings');
    restoreDialog.close();
  } catch (error) {
    backupStatus('restore-status', 'Restore failed. ' + error.message);
  } finally {
    restoring = false;
    $('confirm-restore').disabled = $('cancel-restore').disabled = false;
  }
};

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
const sampleQuery = 'What instrument measures atmospheric pressure?';
const walkthroughSteps = [
  {
    title: 'Explore how text connects',
    description: 'Passage Explorer uses mathematical models called embedders to compare pieces of text. Try a question to see what a model treats as related, or use it to find relevant information in a document. The example encyclopedia and dictionary come with a ready-to-search index.',
    action: 'Load example books',
  },
  {
    title: 'Search by meaning',
    description: 'Try “' + sampleQuery + '” with MiniLM. The model turns the question into numbers and compares them with the numbers it calculated for each sentence. The first search may download about 254 MB of example indexes and the model weights. You can follow its progress in Related passages.',
    action: 'Run sample query',
  },
  {
    title: 'Read a match in context',
    description: 'The percentage shows how similar the model found the text to your query. Read the surrounding text to decide whether it answers your question. Open a match to jump to its highlighted sentence, or use See More to explore additional results.',
    action: 'Open a match',
  },
  {
    title: 'Explore your own questions',
    description: 'Type another question or select text in a document and choose Pin selected text to find connections from that passage. On desktop, right-click your selection to find that action. To search your own documents, use Import files, then Run Vectorizer. Try another embedder in Settings to see how it ranks the same text.',
    action: 'Finish walkthrough',
  },
];
let walkthroughStep = 0;
let walkthroughRevision = 0;
let sampleMatch;

function showWalkthroughStep(focus = false) {
  const step = walkthroughSteps[walkthroughStep];
  $('walkthrough').hidden = false;
  $('walkthrough-title').textContent = step.title;
  $('walkthrough-description').textContent = step.description;
  $('walkthrough-next').textContent = step.action;
  $('walkthrough-next').disabled = false;
  setWalkthroughStatus();
  if (focus) $('walkthrough-title').focus();
}

function setWalkthroughStatus(message) {
  const feedback = $('walkthrough-status');
  feedback.hidden = !message;
  feedback.textContent = message ?? '';
}

function startWalkthrough(focus) {
  walkthroughRevision++;
  walkthroughStep = 0;
  sampleMatch = undefined;
  showWalkthroughStep(focus);
}

function finishWalkthrough() {
  walkthroughRevision++;
  $('walkthrough').hidden = true;
  setWalkthroughStatus();
  $('query').focus();
  storage('state', 'put', true, 'walkthroughSeen')
    .catch(error => status('Could not save walkthrough preference. ' + error.message));
}

$('walkthrough-skip').onclick = finishWalkthrough;
$('walkthrough-replay').onclick = () => {
  $('settings-dialog').close();
  startWalkthrough(true);
};
$('walkthrough-next').onclick = async () => {
  const revision = walkthroughRevision;
  const next = $('walkthrough-next');
  next.disabled = true;
  if (walkthroughStep === 0) {
    setWalkthroughStatus('Opening the example books…');
    const loaded = await loadExamples(false);
    if (revision !== walkthroughRevision) return;
    if (!loaded) {
      setWalkthroughStatus('The example books could not be loaded. Try again in a moment.');
      next.disabled = false;
      return;
    }
  } else if (walkthroughStep === 1) {
    setWalkthroughStatus('Watch Related passages for search and download progress.');
    const loaded = examples.every(book => files.has(book.id)) || await loadExamples(false);
    if (revision !== walkthroughRevision) return;
    if (!loaded) {
      setWalkthroughStatus('The example books could not be loaded. Try again in a moment.');
      next.disabled = false;
      return;
    }
    $('query').value = sampleQuery;
    const match = await setPin({ text: sampleQuery, overlap: [] }, { demo: true });
    if (revision !== walkthroughRevision) return;
    if (!match) {
      setWalkthroughStatus('The sample query didn’t finish. You can try it again.');
      next.disabled = false;
      return;
    }
    sampleMatch = match;
  } else if (walkthroughStep === 2) {
    if (files.has(sampleMatch.fileId)) openFile(sampleMatch.fileId, sampleMatch.key);
  } else {
    finishWalkthrough();
    return;
  }
  walkthroughStep++;
  showWalkthroughStep(true);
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
    const [savedFiles, savedIndex, savedEmbedder, savedGranularity, walkthroughSeen] = await Promise.all([
      storage('files', 'getAll'), storage('state', 'get', 'index'), storage('state', 'get', 'embedder'),
      storage('state', 'get', 'granularity'), storage('state', 'get', 'walkthroughSeen'),
    ]);
    for (const file of savedFiles) files.set(file.id, file);
    if (savedIndex) index = storedIndex(savedIndex, new Set(files.keys()));
    if (Object.hasOwn(embedders, savedEmbedder)) selectedEmbedder = savedEmbedder;
    if (savedGranularity === 'passages') granularity = savedGranularity;
    showSettings();
    ready = true;
    drawNavigation();
    status();
    if (!walkthroughSeen) startWalkthrough(false);
  } catch (error) {
    status('Browser storage unavailable. ' + error.message);
  }
})();
