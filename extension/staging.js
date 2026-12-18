// Some Chromium builds omit the file picker. Stage a file in private browser
// storage and let the download manager copy it to the user's chosen destination.
const prefix = 'video-exporter-';

export async function temporaryFile() {
  const root = await navigator.storage.getDirectory();
  const tab = await chrome.tabs.getCurrent();
  const handle = await root.getFileHandle(prefix + tab.id + '-' + crypto.randomUUID(), { create: true });
  const remove = () => root.removeEntry(handle.name).catch(() => {});
  window.addEventListener('pagehide', remove, { once: true });
  return { handle, remove };
}

export async function cleanStaleFiles() {
  if (!navigator.storage?.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  const tabs = new Set((await chrome.tabs.query({})).map(tab => tab.id));
  for await (const name of root.keys()) {
    const match = /^video-exporter-(\d+)-[a-f0-9-]{36}$/.exec(name);
    if (match && !tabs.has(Number(match[1]))) await root.removeEntry(name).catch(() => {});
  }
}

export async function exportFile(handle, filename) {
  const url = URL.createObjectURL(await handle.getFile());
  try {
    const id = await chrome.downloads.download({ url, filename, saveAs: true, conflictAction: 'uniquify' });
    await new Promise((resolve, reject) => {
      function finish(state) {
        if (state !== 'complete' && state !== 'interrupted') return;
        chrome.downloads.onChanged.removeListener(changed);
        if (state === 'complete') resolve();
        else reject(new Error('INTERRUPTED'));
      }
      function changed(delta) {
        if (delta.id === id) finish(delta.state?.current);
      }
      chrome.downloads.onChanged.addListener(changed);
      // The copy may have completed before the listener was registered.
      chrome.downloads.search({ id }).then(([item]) => finish(item?.state || 'interrupted'))
        .catch(() => finish('interrupted'));
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
