import { Input, UrlSource, HLS_FORMATS, Output, Mp4OutputFormat, StreamTarget, Conversion, parseDash } from './vendor/media.js';
import { dashPlaylists } from './dash.js';
import { webUrl } from './media.js';

function checkPlaylist(text) {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('MANIFEST');
  if (/#EXT-X-(?:SESSION-)?KEY:.*(?:METHOD=SAMPLE-AES|KEYFORMAT="(?!identity"))/i.test(text)) throw new Error('PROTECTED');
  return text;
}

async function readManifest(response) {
  const maxBytes = 16 * 1024 * 1024;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      length += value.length;
      if (length > maxBytes) throw new Error('MANIFEST');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function request(url, init, signal) {
  if (!webUrl(url)) throw new Error('UNSAFE_URL');
  const response = await fetch(url, {
    ...init, credentials: 'include', referrerPolicy: 'no-referrer',
    signal: AbortSignal.any([signal, init.signal, AbortSignal.timeout(60000)].filter(Boolean)),
  });
  if (!response.ok && response.status !== 416) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  return response;
}

function localResponse(text) {
  const data = new TextEncoder().encode(text);
  return new Response(data, { headers: {
    'Content-Length': String(data.byteLength), 'Content-Type': 'application/vnd.apple.mpegurl',
  } });
}

export async function inspectStream(job, signal) {
  const response = await request(job.url, {}, signal);
  const text = await readManifest(response);
  const { url, playlists } = job.kind === 'DASH'
    ? dashPlaylists(text, response.url, parseDash)
    : { url: response.url, playlists: new Map([[response.url, checkPlaylist(text)]]) };

  const source = new UrlSource(url, {
    maxCacheSize: 8 * 1024 * 1024,
    getRetryDelay: (n, error) => n >= 2 || signal.aborted || /HTTP 4|PROTECTED|UNSAFE_URL/.test(error.message)
      ? null : 0.5 * (n + 1),
    async fetchFn(resource, init = {}) {
      const href = resource instanceof Request ? resource.url : String(resource);
      if (playlists.has(href)) return localResponse(playlists.get(href));
      const res = await request(href, init, signal);
      if (res.ok && (/\.m3u8?(?:[?#]|$)/i.test(href) || /mpegurl/i.test(res.headers.get('content-type')))) {
        // Keep the redirected URL on the original response for relative segments.
        checkPlaylist(await readManifest(res.clone()));
      }
      return res;
    },
  });
  const input = new Input({ source, formats: HLS_FORMATS,
    formatOptions: { hls: { offsetTimestampsByDateTime: false } } });
  try {
    const videos = await input.getVideoTracks();
    if (!videos.length) throw new Error('NO_VIDEO');
    const choices = [];
    for (const track of videos) {
      signal.throwIfAborted();
      if (await track.isLive()) throw new Error('LIVE');
      const [height, width, bitrate, audio, duration] = await Promise.all([
        track.getDisplayHeight(), track.getDisplayWidth(), track.getBitrate(),
        track.getPairableAudioTracks(), track.getDurationFromMetadata(),
      ]);
      const sound = [];
      for (const a of audio) {
        if (await a.isLive()) throw new Error('LIVE');
        sound.push({ track: a, language: await a.getLanguageCode(), name: await a.getName(),
          default: (await a.getDisposition()).default, bitrate: await a.getBitrate() });
      }
      sound.sort((a, b) => Number(b.default) - Number(a.default) || b.bitrate - a.bitrate);
      choices.push({ track, height, width, bitrate, duration, sound });
    }
    choices.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
    return { input, choices };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

// StreamTarget closes its own stream even on cancellation. Commit the user's
// file separately, only once the MP4 index and both selected tracks are complete.
export async function saveStream(input, video, audio, file, signal, progress) {
  let size = 0;
  const target = new StreamTarget(new WritableStream({
    async write(chunk) {
      await file.write(chunk);
      size = Math.max(size, chunk.position + chunk.data.byteLength);
    },
  }), { chunked: true, chunkSize: 2 * 1024 * 1024 });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const conversion = await Conversion.init({
    input, output, tracks: 'all', copy: { mode: 'forced', shiftTolerance: Infinity },
    video: track => ({ discard: track !== video }),
    audio: track => ({ discard: track !== audio }),
  });
  if (!conversion.isValid || !conversion.utilizedTracks.includes(video)
    || (audio && !conversion.utilizedTracks.includes(audio))) throw new Error('CODEC');
  conversion.onProgress = (fraction, seconds) => progress(fraction, seconds, size);
  const cancel = () => { void conversion.cancel().catch(() => {}); };
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await conversion.execute();
    signal.throwIfAborted();
    if (!size) throw new Error('EMPTY');
    return size;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
