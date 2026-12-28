import {
  applyRangeSelection,
  formatSelectedUrls,
  normalizeTabs,
  parseClipboardUrls,
} from './logic.js';

const elements = {
  allButton: document.querySelector('#all-button'),
  noneButton: document.querySelector('#none-button'),
  copyButton: document.querySelector('#copy-button'),
  pasteButton: document.querySelector('#paste-button'),
  count: document.querySelector('#count'),
  list: document.querySelector('#tab-list'),
  status: document.querySelector('#status'),
};

let sourceWindow = null;
let tabs = [];
const checkboxes = [];
let selectedIds = new Set();
let selectableCount = 0;
let clipboardBusy = false;
let anchorIndex = null;
let statusTimer = null;

function render() {
  const fragment = document.createDocumentFragment();
  checkboxes.length = 0;
  selectableCount = 0;

  if (tabs.length === 0) {
    const emptyState = document.createElement('div');
    emptyState.className = 'empty-state';
    emptyState.textContent = 'NO TABS FOUND';
    fragment.append(emptyState);
  }

  tabs.forEach((tab, position) => {
    if (tab.url) selectableCount += 1;
    const row = document.createElement('label');
    row.className = 'tab-row';
    row.classList.toggle('is-unavailable', !tab.url);
    row.title = tab.url || 'URL unavailable';

    const checkbox = document.createElement('input');
    checkbox.className = 'tab-checkbox';
    checkbox.type = 'checkbox';
    checkbox.disabled = !tab.url;
    checkbox.dataset.position = String(position);
    checkbox.setAttribute('aria-label', `Select tab ${position + 1}: ${tab.title}`);
    checkbox.setAttribute('aria-description', row.title);
    checkbox.addEventListener('click', handleTabClick);
    checkboxes.push(checkbox);

    const mark = document.createElement('span');
    mark.className = 'checkbox-mark';
    mark.setAttribute('aria-hidden', 'true');

    const number = document.createElement('span');
    number.className = 'tab-number';
    number.textContent = String(position + 1).padStart(2, '0');

    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.url ? tab.title : `URL unavailable | ${tab.title}`;

    row.append(checkbox, mark, number, title);
    fragment.append(row);
  });

  elements.list.replaceChildren(fragment);
}

function renderSelection(start = 0, end = tabs.length - 1) {
  for (let index = start; index <= end; index += 1) {
    checkboxes[index].checked = selectedIds.has(tabs[index].id);
  }
  renderControls();
}

function renderControls() {
  elements.count.textContent = `${selectedIds.size} / ${tabs.length}`;
  elements.allButton.disabled = selectedIds.size === selectableCount;
  elements.noneButton.disabled = selectedIds.size === 0;
  renderClipboardButtons();
}

function renderClipboardButtons() {
  elements.copyButton.disabled = clipboardBusy || selectedIds.size === 0;
  elements.pasteButton.disabled = clipboardBusy || !sourceWindow;
}

function handleTabClick(event) {
  const checkbox = event.currentTarget;
  const position = Number.parseInt(checkbox.dataset.position, 10);

  if (!Number.isInteger(position) || !tabs[position]) {
    return;
  }

  if (event.shiftKey && Number.isInteger(anchorIndex)) {
    selectedIds = applyRangeSelection(
      selectedIds,
      tabs,
      anchorIndex,
      position,
      checkbox.checked,
    );
    renderSelection(Math.min(anchorIndex, position), Math.max(anchorIndex, position));
  } else {
    if (checkbox.checked) {
      selectedIds.add(tabs[position].id);
    } else {
      selectedIds.delete(tabs[position].id);
    }
    anchorIndex = position;
    renderControls();
  }

  checkbox.focus();
}

function selectAll() {
  selectedIds = applyRangeSelection(new Set(), tabs, 0, tabs.length - 1, true);
  anchorIndex = null;
  renderSelection();
}

function selectNone() {
  selectedIds = new Set();
  anchorIndex = null;
  renderSelection();
}

async function handleClipboardClick(event) {
  const button = event.currentTarget;
  const hadFocus = document.activeElement === button;
  clipboardBusy = true;
  renderClipboardButtons();
  clearStatus();
  try {
    if (button === elements.copyButton) {
      await copySelectedUrls();
    } else {
      await pasteClipboardLinks();
    }
  } finally {
    clipboardBusy = false;
    renderClipboardButtons();
    if (hadFocus && document.activeElement === document.body) {
      button.focus();
    }
  }
}

async function copySelectedUrls() {
  const requestedIds = new Set(selectedIds);
  const text = formatSelectedUrls(tabs, requestedIds);
  if (!text) {
    return;
  }

  try {
    const currentTabs = normalizeTabs(await chrome.tabs.query({ windowId: sourceWindow.id }));
    const currentUrls = new Map(currentTabs.map(tab => [tab.id, tab.url]));
    const changed = tabs.filter(tab => currentUrls.get(tab.id) !== tab.url);
    if (changed.some(tab => requestedIds.has(tab.id))) {
      // Keep edits made during the query, but never select a new URL on the user's behalf.
      for (const tab of changed) selectedIds.delete(tab.id);
      tabs = currentTabs;
      anchorIndex = null;
      render();
      renderSelection();
      showStatus('NOT COPIED. REVIEW TABS');
      return;
    }

    await navigator.clipboard.writeText(text);
    showStatus(`COPIED ${requestedIds.size}`);
  } catch (error) {
    console.error('Could not copy selected tab URLs.', error);
    showStatus('COPY FAILED. RETRY');
  }
}

async function pasteClipboardLinks() {
  try {
    const urls = parseClipboardUrls(await navigator.clipboard.readText());
    if (urls.length === 0) {
      showStatus('NO LINKS FOUND');
      return;
    }
    await chrome.windows.create({ url: urls, type: 'normal', incognito: sourceWindow.incognito });
    showStatus(`OPENED ${urls.length}`);
  } catch (error) {
    console.error('Could not open clipboard links.', error);
    showStatus(error instanceof RangeError ? error.message : 'PASTE FAILED');
  }
}

function clearStatus() {
  elements.status.textContent = '';
  elements.status.classList.remove('is-visible');
}

function showStatus(message) {
  window.clearTimeout(statusTimer);
  elements.status.textContent = message;
  elements.status.classList.remove('is-visible');
  void elements.status.offsetWidth;
  elements.status.classList.add('is-visible');

  statusTimer = window.setTimeout(clearStatus, 1400);
}

async function initialize() {
  renderClipboardButtons();
  try {
    const { id, incognito, tabs: browserTabs } = await chrome.windows.getCurrent({ populate: true });
    if (!Number.isInteger(id) || id < 0 || typeof incognito !== 'boolean') {
      throw new Error('Current window unavailable.');
    }
    sourceWindow = { id, incognito };
    tabs = normalizeTabs(browserTabs);
    render();
    selectAll();
  } catch (error) {
    console.error('Could not read browser tabs.', error);
    elements.list.innerHTML = '<div class="empty-state">COULD NOT READ TABS</div>';
    showStatus('ERROR');
  }
}

elements.allButton.addEventListener('click', selectAll);
elements.noneButton.addEventListener('click', selectNone);
elements.copyButton.addEventListener('click', handleClipboardClick);
elements.pasteButton.addEventListener('click', handleClipboardClick);

initialize();
