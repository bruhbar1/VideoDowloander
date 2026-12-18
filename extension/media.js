const mimeExtensions = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/ogg': 'ogv',
  'video/x-matroska': 'mkv', 'video/quicktime': 'mov', 'video/x-msvideo': 'avi',
  'video/mpeg': 'mpeg', 'video/x-flv': 'flv', 'video/3gpp': '3gp',
  'video/x-m4v': 'm4v', 'video/x-ms-wmv': 'wmv',
};
const videoExtension = /\.(mp4|webm|mov|m4v|ogv|mkv|avi|flv|wmv|mpg|mpeg|3gp)$/i;
const streamTypes = /^(?:application|audio|video)\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl|x-m3u8|m3u8)$/;
const part = /(?:\.(?:m4s|m4a|ts|aac|cmfv|cmfa|vtt|mp3|mp4a)|(?:^|\/)(?:init(?:ialization)?|seg(?:ment)?|chunk|frag(?:ment)?|part|audio)(?:[_.-]?\d.*|[-_.].*)?\.(?:mp4|webm))$/i;

export function webUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.href.length > 16384) return null;
    parsed.hash = '';
    return parsed;
  } catch {
    return null;
  }
}

export function classify(url, contentType = '', fromVideo = false) {
  const parsed = webUrl(url);
  if (!parsed) return null;
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const path = parsed.pathname;
  if (mime === 'text/html' || mime.startsWith('image/')) return null;
  if (streamTypes.test(mime) || /\.m3u8?\/?$/i.test(path)) return { kind: 'HLS', ext: 'mp4' };
  if (mime === 'application/dash+xml' || /\.mpd\/?$/i.test(path)) return { kind: 'DASH', ext: 'mp4' };
  if ((!fromVideo && part.test(path)) || mime.startsWith('audio/') || mime === 'video/mp2t') return null;
  const ext = Object.hasOwn(mimeExtensions, mime) ? mimeExtensions[mime] : videoExtension.exec(path)?.[1]?.toLowerCase();
  // Some CDNs serve the playlist through an extensionless route. Never
  // classify the segment requests as playlists just because they contain /hls/.
  if (!ext && /^(?:application\/(?:octet-stream|binary)|text\/plain|binary\/octet-stream)?$/.test(mime)) {
    const format = (parsed.searchParams.get('format') || parsed.searchParams.get('type') || '').toLowerCase();
    const name = parsed.searchParams.get('filename') || parsed.searchParams.get('file') || '';
    if (/^(?:mpd|dash)$/.test(format) || /\.mpd$/i.test(name) || /\/(?:dash\/manifest|manifest\.mpd)\/?$/i.test(path)) {
      return { kind: 'DASH', ext: 'mp4' };
    }
    if (/^(?:hls|m3u8)$/.test(format) || /\.m3u8$/i.test(name)
      || /\/(?:m3u8|hls\/(?:index|master|playlist|manifest)|(?:index|master|playlist)\.m3u8\/[^/]+)\/?$/i.test(path)) {
      return { kind: 'HLS', ext: 'mp4' };
    }
  }
  if (!ext && !fromVideo) return null;
  return { kind: 'file', ext: ext || 'mp4' };
}

export function fromHeaders({ statusCode, responseHeaders, url, method }) {
  if (method !== 'GET' || statusCode < 200 || statusCode >= 300) return null;
  const header = name => responseHeaders?.find(h => h.name.toLowerCase() === name)?.value || '';
  const type = classify(url, header('content-type'));
  if (!type) return null;
  const size = statusCode === 206
    ? Number(header('content-range').match(/\/(\d+)$/)?.[1])
    : Number(header('content-length'));
  return { ...type, url: webUrl(url).href, size: type.kind === 'file' && size > 0 ? size : 0 };
}

export function isStream(item) {
  return item.kind === 'HLS' || item.kind === 'DASH';
}

export function mergeSources(network, frames) {
  const items = new Map(network.map(item => [item.url, item]));
  for (const { result, frameId } of frames) {
    for (const hit of result?.sources || []) {
      const blob = hit.url.startsWith('blob:') && hit.player;
      const type = blob ? { kind: 'blob', ext: mimeExtensions[hit.mime] || 'mp4' }
        : classify(hit.url, hit.mime, hit.player);
      if (!type) continue;
      const url = blob ? hit.url : webUrl(hit.url).href;
      const existing = items.get(url);
      if (existing && !hit.player) continue;
      items.set(url, { ...type, ...existing, url, frameId, player: hit.player,
        height: hit.height, duration: hit.duration, label: hit.label, size: existing?.size || hit.size });
    }
  }
  // Prefer a player source or master playlist over a single rendition or an incidental video.
  const rank = item => (item.player ? 8 : 0) + (isStream(item) ? 4 : 0)
    + (isStream(item) && /master|manifest|multivariant/i.test(new URL(item.url).pathname) ? 2 : 0);
  return [...items.values()].sort((a, b) => rank(b) - rank(a));
}

export function filename(title, ext) {
  const base = (title || '').normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(videoExtension, '')
    .replace(/^[. ]+|[. ]+$/g, '').replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '_$1');
  let short = '';
  const encoder = new TextEncoder();
  let length = 0;
  for (const char of base) {
    length += encoder.encode(char).length;
    if (length > 180) break;
    short += char;
  }
  return (short.replace(/[. ]+$/g, '') || 'Видео') + '.' + ext;
}

export function time(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const n = Math.floor(seconds);
  const two = v => String(v).padStart(2, '0');
  return (n >= 3600 ? Math.floor(n / 3600) + ':' : '') + two(Math.floor(n / 60) % 60) + ':' + two(n % 60);
}

export function bytes(size) {
  if (!size) return '';
  const step = Math.min(3, Math.floor(Math.log(size) / Math.log(1024)));
  return (size / 1024 ** step).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' ' + ['Б', 'КБ', 'МБ', 'ГБ'][step];
}
