import test from 'node:test';
import assert from 'node:assert/strict';

async function openPopup(t, tabs, incognito = false) {
  const checkboxes = [];
  function element(tag) {
    const node = {
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      append() {},
      focus() {},
      setAttribute() {},
      addEventListener(type, listener) { this[type] = listener; },
    };
    if (tag === 'input') checkboxes.push(node);
    return node;
  }

  const writes = [];
  const ready = Promise.withResolvers();
  const controls = {
    '#tab-list': {
      replaceChildren: ready.resolve,
      querySelectorAll: () => checkboxes,
      set innerHTML(value) { ready.resolve(value); },
    },
  };
  const source = { id: 17, incognito, tabs };
  globalThis.chrome = {
    windows: { getCurrent: async () => source },
    tabs: { query: async () => source.tabs },
  };
  globalThis.window = { clearTimeout() {}, setTimeout() {} };
  globalThis.document = {
    createElement: element,
    createDocumentFragment() {
      checkboxes.length = 0;
      return element();
    },
    querySelector(selector) { return controls[selector] ??= element(); },
  };
  navigator.clipboard = { async writeText(text) { writes.push(text); } };
  t.after(() => {
    delete globalThis.chrome;
    delete globalThis.window;
    delete globalThis.document;
    delete navigator.clipboard;
  });
  t.mock.method(console, 'error', () => {});

  await import(`../popup.js?test=${encodeURIComponent(t.name)}`);
  await ready.promise;

  return {
    controls, checkboxes, source, writes,
    copy: controls['#copy-button'],
    paste: controls['#paste-button'],
    status: controls['#status'],
  };
}

test('changing selection cannot interrupt a pending copy and denied writes can be retried', async (t) => {
  const { controls, checkboxes, writes, copy, paste, status } = await openPopup(t, [
    { id: 1, index: 0, url: 'https://one.example/' },
    { id: 2, index: 1, url: '' },
  ]);
  const started = Promise.withResolvers();
  const write = Promise.withResolvers();
  navigator.clipboard.writeText = (text) => {
    writes.push(text);
    started.resolve();
    return writes.length === 1 ? write.promise : Promise.resolve();
  };
  const pending = copy.click({ currentTarget: copy });
  await started.promise;
  controls['#none-button'].click();
  controls['#all-button'].click();
  assert.equal(copy.disabled, true);
  assert.equal(paste.disabled, true);
  assert.equal(controls['#count'].textContent, '1 / 2');
  assert.equal(checkboxes[1].disabled, true);
  assert.equal(checkboxes[1].checked, false);

  write.reject(new DOMException('Denied', 'NotAllowedError'));
  await pending;
  assert.match(status.textContent, /COPY FAILED/);
  assert.equal(copy.disabled, false);
  assert.equal(paste.disabled, false);
  await copy.click({ currentTarget: copy });
  assert.deepEqual(writes, ['https://one.example/', 'https://one.example/']);
  assert.equal(status.textContent, 'COPIED 1');
});

test('Shift-click updates only the selected range, including in reverse order', async (t) => {
  const tabs = Array.from({ length: 1000 }, (_, index) => ({
    id: index + 1, index, url: index === 501 ? '' : 'https://example.com/' + index,
  }));
  const { controls, checkboxes } = await openPopup(t, tabs);
  const writes = [];
  const click = (index, shiftKey = false) => {
    const box = checkboxes[index];
    box.checked = !box.checked;
    writes.length = 0; // Count only the extension's writes after the browser toggles the target.
    box.click({ currentTarget: box, shiftKey });
  };
  click(502);
  checkboxes.forEach((box, index) => {
    let checked = box.checked;
    Object.defineProperty(box, 'checked', {
      get() { return checked; },
      set(value) { checked = value; writes.push(index); },
    });
  });
  click(500, true);
  assert.deepEqual(writes, [500, 501, 502]);
  assert.equal(controls['#count'].textContent, '997 / 1000');
  click(500, true);
  assert.deepEqual(writes, [500, 501, 502]);
  assert.equal(controls['#count'].textContent, '999 / 1000');
  assert.equal(checkboxes[501].checked, false);
  assert.equal(checkboxes[502].checked, true);
});

test('a selected redirect leaves the clipboard intact until the new selection is reviewed', async (t) => {
  const { source, controls, checkboxes, copy, writes, status } = await openPopup(t, [
    { id: 1, index: 0, url: 'https://one.example/' },
    { id: 2, index: 1, pendingUrl: 'https://before.example/' },
  ]);
  source.tabs = [
    { id: 1, index: 2, url: 'https://one.example/' },
    { id: 2, index: 1, url: 'https://after.example/' },
    { id: 3, index: 0, url: 'https://new.example/' },
    { id: 4, index: 3, url: '' },
  ];

  await copy.click({ currentTarget: copy });
  assert.deepEqual(writes, []);
  assert.match(status.textContent, /NOT COPIED/);
  assert.equal(controls['#count'].textContent, '1 / 4');
  assert.deepEqual(checkboxes.map(box => box.checked), [false, false, true, false]);
  assert.equal(checkboxes[3].disabled, true);

  checkboxes[1].checked = true;
  checkboxes[1].click({ currentTarget: checkboxes[1] });
  assert.equal(controls['#all-button'].disabled, false);
  await copy.click({ currentTarget: copy });
  assert.deepEqual(writes, ['https://after.example/\nhttps://one.example/']);
});

test('moving a tab to another window cannot copy it or a replacement at the same index', async (t) => {
  const { source, copy, writes, status } = await openPopup(t, [
    { id: 1, index: 0, url: 'https://moved.example/' },
  ]);
  const other = { id: 42, incognito: false, tabs: source.tabs };
  source.tabs = [{ id: 2, index: 0, url: 'https://replacement.example/' }];
  chrome.windows.getCurrent = async () => other;
  chrome.tabs.query = async ({ windowId }) => windowId === source.id ? source.tabs : other.tabs;

  await copy.click({ currentTarget: copy });
  assert.deepEqual(writes, []);
  assert.match(status.textContent, /NOT COPIED/);
  assert.equal(copy.disabled, true);
});

test('copy keeps the displayed order and click selection during a tab check', async (t) => {
  const { controls, copy, writes, status } = await openPopup(t, [
    { id: 1, index: 0, url: 'https://one.example/' },
    { id: 2, index: 1, url: 'https://two.example/' },
  ]);
  const query = Promise.withResolvers();
  chrome.tabs.query = () => query.promise;
  const pending = copy.click({ currentTarget: copy });
  controls['#none-button'].click();
  query.resolve([
    { id: 2, index: 0, url: 'https://two.example/' },
    { id: 3, index: 1, url: 'https://new.example/' },
    { id: 1, index: 2, url: 'https://one.example/' },
  ]);
  await pending;
  assert.deepEqual(writes, ['https://one.example/\nhttps://two.example/']);
  assert.equal(status.textContent, 'COPIED 2');
  assert.equal(copy.disabled, true);
});

test('a failed tab check never writes cached URLs and can be retried', async (t) => {
  const { source, copy, writes, status } = await openPopup(t, [
    { id: 1, index: 0, url: 'https://one.example/' },
  ]);
  chrome.tabs.query = async () => { throw new Error('Window unavailable'); };
  await copy.click({ currentTarget: copy });
  assert.deepEqual(writes, []);
  assert.match(status.textContent, /COPY FAILED/);
  assert.equal(copy.disabled, false);
  chrome.tabs.query = async () => source.tabs;
  await copy.click({ currentTarget: copy });
  assert.deepEqual(writes, ['https://one.example/']);
});

test('unknown window privacy keeps paste disabled', async (t) => {
  const { paste } = await openPopup(t, [], null);
  assert.equal(paste.disabled, true);
});

for (const incognito of [true, false]) {
  test(`paste keeps the source window mode (incognito=${incognito})`, async (t) => {
    const { paste } = await openPopup(t, [], incognito);
    const opened = [];
    chrome.windows.getCurrent = async () => ({ id: 42, incognito: !incognito });
    chrome.windows.create = async options => opened.push(options);
    navigator.clipboard.readText = async () => 'https://one.example/ https://one.example/';
    await paste.click({ currentTarget: paste });
    assert.deepEqual(opened, [{
      type: 'normal', incognito, url: ['https://one.example/', 'https://one.example/'],
    }]);
  });
}

test('a denied incognito window never falls back to a regular window', async (t) => {
  const { paste, status } = await openPopup(t, [], true);
  const attempts = [];
  chrome.windows.create = async ({ incognito }) => {
    attempts.push(incognito);
    throw new Error('Incognito disabled');
  };
  navigator.clipboard.readText = async () => 'https://private.example/';
  await paste.click({ currentTarget: paste });
  assert.deepEqual(attempts, [true]);
  assert.match(status.textContent, /PASTE FAILED/);
  assert.equal(paste.disabled, false);
});
