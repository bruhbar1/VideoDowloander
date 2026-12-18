// Injected on demand in the isolated world of each frame. Keep these functions self-contained.
export async function scanFrame() {
  const sources = [];
  let streaming = false;
  const roots = [document];
  const blobs = [];
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }
    for (const video of root.querySelectorAll('video')) {
      const current = video.currentSrc || video.src;
      const candidates = [[current, ''], ...Array.from(video.querySelectorAll('source[src]'), el => [el.src, el.type])];
      for (const [url, mime] of candidates) {
        if (!url || sources.length >= 100) continue;
        const hit = {
          url, mime, player: true, height: url === current ? video.videoHeight : 0,
          duration: url === current && Number.isFinite(video.duration) ? video.duration : 0,
          label: (video.title || video.getAttribute('aria-label') || '').slice(0, 130),
        };
        if (url.startsWith('blob:')) {
          // A real Blob is readable in this frame, whereas MediaSource is only a playback handle.
          blobs.push(fetch(url).then(response => {
            if (response.ok) {
              hit.mime = response.headers.get('Content-Type') || '';
              hit.size = Number(response.headers.get('Content-Length'));
              sources.push(hit);
            } else streaming = true;
            return response.body?.cancel();
          }).catch(() => { streaming = true; }));
        } else if (/^https?:/i.test(url)) {
          sources.push(hit);
        }
      }
      if (video.srcObject) streaming = true;
    }
  }
  await Promise.all(blobs);
  // Recover requests made before the extension was installed or reloaded.
  const entries = performance.getEntriesByType('resource').reverse();
  for (const entry of entries) {
    if (sources.length >= 150) break;
    if (!/\.(?:m3u8?|mpd|mp4|webm|mov|m4v|ogv|mkv|avi|flv|wmv|mpg|mpeg|3gp)(?:$|[?#])/i.test(entry.name)) continue;
    sources.push({ url: entry.name, mime: entry.contentType || '', player: false });
  }
  return { sources, streaming };
}

export function saveBlob(url, name) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}
