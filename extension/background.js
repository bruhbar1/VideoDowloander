import { fromHeaders } from './media.js';

const filter = { urls: ['http://*/*', 'https://*/*'] };
const pending = new Map();

// A tab can receive overlapping range responses. Serialize its storage writes.
function enqueue(tabId, change) {
  const operation = (pending.get(tabId) || Promise.resolve())
    .then(() => change('media:' + tabId))
    .catch(error => console.warn('Не удалось обновить список видео', error.message))
    .finally(() => {
      if (pending.get(tabId) === operation) pending.delete(tabId);
    });
  pending.set(tabId, operation);
}

function clear(tabId, closed = false) {
  enqueue(tabId, async key => {
    await chrome.storage.session.remove(key);
    if (!closed) await chrome.action.setBadgeText({ tabId, text: '' });
  });
}

chrome.webRequest.onBeforeRequest.addListener(({ tabId }) => {
  if (tabId >= 0) clear(tabId);
}, { ...filter, types: ['main_frame'] });

chrome.tabs.onRemoved.addListener(id => clear(id, true));
chrome.tabs.onReplaced.addListener((_, id) => clear(id, true));

chrome.webRequest.onHeadersReceived.addListener(details => {
  const { tabId, initiator } = details;
  if (tabId < 0 || initiator?.startsWith('chrome-extension:')) return;
  const item = fromHeaders(details);
  if (!item) return;
  enqueue(tabId, async key => {
    const list = (await chrome.storage.session.get(key))[key] || [];
    const index = list.findIndex(old => old.url === item.url);
    if (index >= 0) {
      if (!item.size || list[index].size === item.size) return;
      list[index] = item;
    } else {
      list.push(item);
    }
    // Bound session storage even when every request has a new signed URL.
    while (list.length > 50 || JSON.stringify(list).length > 96000) {
      const oldestFile = list.findIndex(old => old.kind === 'file');
      list.splice(Math.max(0, oldestFile), 1);
    }
    await chrome.storage.session.set({ [key]: list });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#3159d7' });
    await chrome.action.setBadgeText({ tabId, text: String(list.length) });
  });
}, { ...filter, types: ['media', 'xmlhttprequest', 'other', 'sub_frame', 'main_frame', 'object'] }, ['responseHeaders']);
