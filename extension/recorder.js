export function recordingFormat() {
  const format = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm']
    .find(value => MediaRecorder.isTypeSupported(value));
  if (!format) throw new Error('CODEC');
  return { mimeType: format, ext: format.startsWith('video/mp4') ? 'mp4' : 'webm' };
}

export async function recordTab(file, format, controls, update) {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser', frameRate: { ideal: 30, max: 60 } },
    audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
    systemAudio: 'exclude', monitorTypeSurfaces: 'exclude',
  });
  const video = stream.getVideoTracks()[0];
  const audio = stream.getAudioTracks()[0];
  let timer;
  try {
    if (video.getSettings().displaySurface !== 'browser') throw new Error('TAB_REQUIRED');
    const recorder = new MediaRecorder(stream, { mimeType: format.mimeType, videoBitsPerSecond: 6_000_000 });
    return await new Promise((resolve, reject) => {
      let written = 0;
      let writes = Promise.resolve();
      let error;
      let elapsed = 0;
      let start = performance.now();
      const elapsedSeconds = () => (elapsed + (recorder.state === 'recording' ? performance.now() - start : 0)) / 1000;
      const render = () => update(elapsedSeconds(), written, Boolean(audio && audio.readyState === 'live'), recorder.state);
      function stop() {
        if (recorder.state === 'inactive') return;
        controls.stop.disabled = true;
        controls.pause.disabled = true;
        recorder.stop();
      }
      controls.stop.onclick = stop;
      controls.pause.onclick = () => {
        if (recorder.state === 'recording') {
          elapsed = elapsedSeconds() * 1000;
          recorder.pause();
        } else if (recorder.state === 'paused') {
          start = performance.now();
          recorder.resume();
        }
        render();
      };
      recorder.ondataavailable = ({ data }) => {
        if (!data.size || error) return;
        writes = writes.then(async () => {
          if (error) return;
          await file.write(data);
          written += data.size;
        }).catch(reason => { error = reason; stop(); });
      };
      recorder.onerror = event => { error = event.error || new Error('RECORD'); stop(); };
      recorder.onstop = async () => {
        await writes;
        if (error || !written) reject(error || new Error('EMPTY'));
        else resolve(written);
      };
      video.onended = stop;
      recorder.start(1000);
      render();
      timer = setInterval(render, 500);
    });
  } finally {
    clearInterval(timer);
    stream.getTracks().forEach(track => track.stop());
  }
}
