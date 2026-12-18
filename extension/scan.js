// Injected on demand in the isolated world of each frame. Keep these functions self-contained.
export async function scanFrame() {
  const sources = [];
  const players = [];
  const refs = globalThis.__videoExporterPlayers ??= new Map();
  for (const [id, entry] of refs) {
    if (!entry.video.isConnected || entry.video.srcObject !== entry.object) {
      clearTimeout(entry.expiry);
      refs.delete(id);
    }
  }
  let streaming = false;
  let protectedVideo = false;
  const roots = [document];
  const blobs = [];
  for (const root of roots) {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) roots.push(el.shadowRoot);
    }
    for (const video of root.querySelectorAll('video')) {
      const current = video.currentSrc || video.src;
      if (video.mediaKeys) {
        protectedVideo = true;
        continue;
      }
      const addPlayer = () => {
        streaming = true;
        if (!video.videoWidth || !video.videoHeight || !video.captureStream || !globalThis.MediaRecorder) return;
        let id = [...refs].find(([, entry]) => entry.video === video)?.[0];
        if (!id) {
          id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
        }
        if (players.some(player => player.id === id)) return;
        // Keep this exact DOM wrapper alive while the user is in the file picker.
        clearTimeout(refs.get(id)?.expiry);
        const expiry = setTimeout(() => refs.delete(id), 10 * 60 * 1000);
        refs.set(id, { video, object: video.srcObject, expiry });
        players.push({ id, src: current, height: video.videoHeight,
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          paused: video.paused, position: video.currentTime, seekable: video.seekable.length > 0 && video.seekable.start(0) < 0.5 });
      };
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
            } else addPlayer();
            return response.body?.cancel();
          }).catch(addPlayer));
        } else if (/^https?:/i.test(url)) {
          sources.push(hit);
        }
      }
      if (video.srcObject) addPlayer();
    }
  }
  await Promise.all(blobs);
  // Recover requests made before the extension was installed or reloaded.
  const entries = performance.getEntriesByType('resource').reverse();
  for (const entry of entries) {
    if (sources.length >= 150) break;
    if (!/\.(?:m3u8?|mpd|mp4|webm|mov|m4v|ogv|mkv|avi|flv|wmv|mpg|mpeg|3gp)(?:$|[/?#])/i.test(entry.name)
      && !/(?:mpegurl|m3u8|dash\+xml|^video\/)/i.test(entry.contentType || '')
      && !/(?:\/(?:hls|dash|m3u8)\/|\/m3u8(?:[?#]|$)|[?&](?:format|type|file|filename)=)/i.test(entry.name)) continue;
    sources.push({ url: entry.name, mime: entry.contentType || '', player: false });
  }
  return { sources, streaming, players, protectedVideo };
}

export function saveBlob(url, name) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}
