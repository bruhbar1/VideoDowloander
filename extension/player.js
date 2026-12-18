// Runs in the extension's isolated world, in the same document that found
// the player. The site cannot read the extension port or select the output file.
function armPlayer(id, src, nonce) {
  const entry = globalThis.__videoExporterPlayers?.get(id);
  const video = entry?.video;
  const selected = () => video?.isConnected && (video.currentSrc || video.src) === src && video.srcObject === entry.object;
  if (!selected()) return 'PLAYER_GONE';
  if (video.mediaKeys) return 'PROTECTED';
  if (!video.captureStream || !globalThis.MediaRecorder) return 'PLAYER_DENIED';

  const expiry = setTimeout(disarm, 15000);
  function disarm() {
    clearTimeout(expiry);
    chrome.runtime.onConnect.removeListener(connect);
  }
  function connect(port) {
    if (port.name !== nonce) return;
    disarm();
    let recorder, stream, timer, error, ack;
    let closed = false;
    let bytesQueued = 0;
    let writes = Promise.resolve();
    const send = message => {
      if (!closed) port.postMessage(message);
    };
    function stop() {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    }
    function cleanup() {
      clearInterval(timer);
      video.removeEventListener('ended', stop);
      video.removeEventListener('emptied', stop);
      for (const track of stream?.getTracks() || []) track.stop();
    }
    port.onDisconnect.addListener(() => {
      closed = true;
      ack?.();
      stop();
      cleanup();
    });
    function report() {
      if (recorder.state === 'inactive') return;
      send({ type: 'status', state: recorder.state, position: video.currentTime, paused: video.paused,
        audio: stream.getAudioTracks().some(track => track.readyState === 'live' && !track.muted) });
    }
    // Chromium serializes extension messages as JSON. Acknowledge one small
    // block at a time, so that a slow disk cannot fill the messaging queue.
    async function transmit(blob) {
      const block = 384 * 1024;
      for (let offset = 0; offset < blob.size && !closed; offset += block) {
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob.slice(offset, offset + block));
        });
        if (closed) return;
        await new Promise(resolve => {
          ack = resolve;
          send({ type: 'chunk', data });
        });
      }
    }
    async function begin({ mimeType, rewind }) {
      if (video.mediaKeys) throw new Error('PROTECTED');
      if (!selected()) throw new Error('PLAYER_GONE');
      if (rewind) {
        if (!video.seekable.length || video.seekable.start(0) > 0.5) throw new Error('CANNOT_SEEK');
        video.currentTime = video.seekable.start(0);
      }
      if (video.paused) await video.play();
      if (closed) return;
      if (video.mediaKeys || !selected()) throw new Error('PLAYER_GONE');
      stream = video.captureStream();
      if (!stream.getVideoTracks().length) throw new Error('PLAYER_DENIED');
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
      recorder.ondataavailable = ({ data }) => {
        if (closed || !data.size || error) return;
        bytesQueued += data.size;
        if (bytesQueued > 64 * 1024 * 1024) {
          error = 'SLOW_DISK';
          stop();
          return;
        }
        writes = writes.then(() => transmit(data))
          .catch(() => { error = 'RECORD'; stop(); })
          .finally(() => { bytesQueued -= data.size; });
      };
      recorder.onerror = () => { error = 'RECORD'; stop(); };
      recorder.onstop = async () => {
        cleanup();
        await writes;
        send(error ? { type: 'error', error } : { type: 'done' });
      };
      video.addEventListener('ended', stop);
      video.addEventListener('emptied', stop);
      recorder.start(1000);
      report();
      timer = setInterval(report, 500);
    }
    port.onMessage.addListener(message => {
      if (message.type === 'start') {
        begin(message).catch(reason => {
          cleanup();
          const code = ['PROTECTED', 'PLAYER_GONE', 'CANNOT_SEEK'].includes(reason.message)
            ? reason.message : reason.name === 'NotAllowedError' ? 'PLAYER_PAUSED' : 'PLAYER_DENIED';
          send({ type: 'error', error: code });
        });
      } else if (message.type === 'ack') {
        ack?.();
        ack = null;
      } else if (message.type === 'stop') stop();
      else if (message.type === 'pause' && recorder && recorder.state !== 'inactive') {
        if (recorder.state === 'recording') recorder.pause();
        else recorder.resume();
        report();
      }
    });
  }
  chrome.runtime.onConnect.addListener(connect);
  return 'OK';
}

export async function recordPlayer(job, file, format, controls, update, rewind) {
  const { tabId, documentId, frameId } = job;
  const nonce = crypto.randomUUID();
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [frameId] };
  const [check] = await chrome.scripting.executeScript({
    target, func: armPlayer, args: [job.id, job.src, nonce],
  }).catch(() => []);
  if (check?.result !== 'OK') throw new Error(check?.result || 'PLAYER_GONE');

  const port = chrome.tabs.connect(tabId, documentId ? { documentId, name: nonce } : { frameId, name: nonce });
  let bytes = 0;
  let writing = Promise.resolve();
  let ready = false;
  try {
    return await new Promise((resolve, reject) => {
      const fail = code => reject(new Error(code));
      const timeout = setTimeout(() => fail('PLAYER_PAUSED'), 20000);
      port.onDisconnect.addListener(() => {
        clearTimeout(timeout);
        void chrome.runtime.lastError;
        fail('PLAYER_GONE');
      });
      port.onMessage.addListener(message => {
        clearTimeout(timeout);
        if (message.type === 'error') return fail(message.error);
        if (message.type === 'done') return bytes ? resolve(bytes) : fail('EMPTY');
        if (message.type === 'status') {
          ready = true;
          update(message.position, bytes, message.audio, message.state, message.paused);
        }
        if (message.type === 'chunk') {
          const binary = atob(message.data);
          const data = new Uint8Array(binary.length);
          for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
          writing = file.write(data).then(() => {
            bytes += data.length;
            port.postMessage({ type: 'ack' });
          }).catch(reject);
        }
      });
      controls.stop.onclick = () => {
        controls.stop.disabled = controls.pause.disabled = true;
        if (!ready) return fail('PLAYER_PAUSED');
        port.postMessage({ type: 'stop' });
      };
      controls.pause.onclick = () => port.postMessage({ type: 'pause' });
      port.postMessage({ type: 'start', mimeType: format.mimeType, rewind });
    });
  } finally {
    port.disconnect();
    await writing;
  }
}
