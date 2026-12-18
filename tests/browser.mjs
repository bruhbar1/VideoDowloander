import { chromium } from 'playwright';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { unzipSync } from 'fflate';

const work = path.resolve('test-results');
const fixtures = path.join(work, 'sample');
fs.mkdirSync(fixtures, { recursive: true });

function unpackRelease() {
  const zip = fs.readFileSync('dist/VideoExporter.zip');
  const digest = createHash('sha256').update(zip).digest('hex');
  assert.equal(fs.readFileSync('dist/VideoExporter.zip.sha256', 'utf8').trim(), digest + '  VideoExporter.zip');
  const dest = fs.mkdtempSync(path.join(work, 'release-'));
  const files = unzipSync(zip);
  assert.ok(files['manifest.json'] && files['vendor/NOTICE.txt']);
  for (const [name, data] of Object.entries(files)) {
    assert.match(name, /^(?:icons\/|vendor\/)?[a-zA-Z0-9-]+\.(?:png|js|json|css|html|txt)$/);
    assert.deepEqual(Buffer.from(data), fs.readFileSync(path.join('extension', name)));
    fs.mkdirSync(path.dirname(path.join(dest, name)), { recursive: true });
    fs.writeFileSync(path.join(dest, name), data);
  }
  console.log('Проверен архив VideoExporter.zip · SHA-256 ' + digest);
  return dest;
}

const extension = process.argv.includes('--archive') ? unpackRelease() : path.resolve('extension');
const ffprobe = process.env.FFPROBE || 'ffprobe';
const ffmpeg = (...args) => execFileSync(process.env.FFMPEG || 'ffmpeg', ['-loglevel', 'error', '-y', ...args], { cwd: fixtures });
ffmpeg('-f', 'lavfi', '-i', 'testsrc2=size=480x270:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-t', '7', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-c:a', 'aac', 'lesson.mp4');
ffmpeg('-i', 'lesson.mp4', '-c', 'copy', '-hls_time', '2', '-hls_list_size', '0', 'high.m3u8');
ffmpeg('-i', 'lesson.mp4', '-vf', 'scale=320:180', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48',
  '-c:a', 'copy', '-hls_time', '2', '-hls_list_size', '0', 'low.m3u8');
fs.writeFileSync(path.join(fixtures, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=400000,RESOLUTION=320x180\nlow.m3u8\n'
  + '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=480x270\nhigh.m3u8\n');
ffmpeg('-i', 'lesson.mp4', '-c', 'copy', '-f', 'dash', '-seg_duration', '2', 'demo.mpd');
ffmpeg('-i', 'lesson.mp4', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', 'mp4', 'source.bin');
ffmpeg('-f', 'lavfi', '-i', 'color=c=navy:s=160x90:r=2', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=16000',
  '-t', '8121', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-c:a', 'aac', '-b:a', '16k',
  '-hls_time', '30', '-hls_list_size', '0', 'long.m3u8');
const high = fs.readFileSync(path.join(fixtures, 'high.m3u8'), 'utf8');
fs.writeFileSync(path.join(fixtures, 'fallback.m3u8'), high);
fs.writeFileSync(path.join(fixtures, 'live.m3u8'), high.replace('#EXT-X-ENDLIST', ''));
fs.writeFileSync(path.join(fixtures, 'protected.m3u8'), high.replace('#EXTM3U', '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="ignored"'));

let base;
const requests = [];
function serve(req, res) {
  const { pathname, search } = new URL(req.url, 'http://localhost');
  const name = pathname.slice(1);
  requests.push(req.url);
  if (name === 'course') {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end('<title>Северное сияние. Как снимать ночью</title><iframe width="600" height="360" src="' + base + '/mse"></iframe>');
    return;
  }
  if (name === 'mse') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<video controls width="480"></video><script>'
      + 'const video=document.querySelector("video"), ms=new MediaSource();video.src=URL.createObjectURL(ms);'
      + 'ms.onsourceopen=async()=>{const buf=ms.addSourceBuffer(\'video/mp4; codecs="avc1.42C01E, mp4a.40.2"\');'
      + 'buf.onupdateend=()=>ms.endOfStream();buf.appendBuffer(await (await fetch("source.bin")).arrayBuffer());};'
      + '</script>');
    return;
  }
  if (name === 'hls/playlist') {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.end(high.replaceAll('high', base + '/high'));
    return;
  }
  if (name === 'empty') {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Empty</title>');
    return;
  }
  if (name === 'demo') {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end('<title>Северное сияние. Как снимать ночью</title>'
      + '<video preload="metadata" src="lesson.mp4"></video><script>fetch("master.m3u8?signature=secret")</script>');
    return;
  }
  if (name === 'watch') {
    res.setHeader('Content-Type', 'text/html;charset=utf-8');
    res.end('<title>Северное сияние. Как снимать ночью</title><iframe src="' + base + '/player"></iframe>');
    return;
  }
  if (name === 'player') {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Set-Cookie', 'lesson=on; HttpOnly; SameSite=Lax; Path=/');
    res.end('<video preload="metadata" src="lesson.mp4#t=0.1"></video><script>'
      + 'fetch("master.m3u8?signature=secret");fetch("demo.mpd"); fetch("endpoint");'
      + 'const root=document.body.appendChild(document.createElement("div")).attachShadow({mode:"open"}); const other=document.createElement("video");'
      + 'other.src="shadow.webm";other.preload="none";root.append(other);</script>');
    return;
  }
  if (name === 'master.m3u8' && (search !== '?signature=secret' || !req.headers.cookie?.includes('lesson=on'))) {
    res.writeHead(403).end(); return;
  }
  if (name === 'endpoint') {
    res.setHeader('Content-Type', 'video/mp4');
    res.end('video'); return;
  }
  const filepath = path.join(fixtures, path.basename(name));
  if (!name || !fs.existsSync(filepath) || !fs.statSync(filepath).isFile()) {
    res.writeHead(404).end(); return;
  }
  const data = fs.readFileSync(filepath);
  const types = { '.mp4': 'video/mp4', '.ts': 'video/mp2t', '.m3u8': 'application/vnd.apple.mpegurl', '.mpd': 'application/dash+xml' };
  res.setHeader('Content-Type', types[path.extname(name)] || 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');
  const range = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  if (range) {
    const start = Number(range[1]);
    const end = Math.min(Number(range[2] || Infinity), data.length - 1);
    if (start >= data.length) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + data.length }).end(); return;
    }
    res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + data.length,
      'Content-Length': end + 1 - start });
    res.end(data.subarray(start, end + 1));
  } else res.end(data);
}

async function serveLocal() {
  const server = createServer(serve);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, url: 'http://127.0.0.1:' + server.address().port };
}

const main = await serveLocal();
const cdn = await serveLocal();
base = cdn.url;
let context;

async function copyResult(page, name) {
  const data = await page.evaluate(async () => {
    const file = await window.saved.getFile();
    const reader = new FileReader();
    const done = new Promise(resolve => reader.onload = () => resolve(reader.result));
    reader.readAsDataURL(file);
    return done;
  });
  const result = path.join(work, name);
  fs.writeFileSync(result, Buffer.from(data.split(',')[1], 'base64'));
  const info = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', result]));
  assert.deepEqual(info.streams.map(s => s.codec_type).sort(), ['audio', 'video']);
  if (name !== 'long.mp4') {
    const pcm = execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v', 'error', '-i', result, '-map', '0:a:0',
      '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1']);
    let audible = 0;
    for (let i = 0; i < pcm.length; i += 2) {
      if (Math.abs(pcm.readInt16LE(i)) > 20) audible++;
    }
    assert.ok(audible > 2000, name + ' содержит тишину');
  }
  const video = info.streams.find(s => s.codec_type === 'video');
  let duration = Number(info.format.duration);
  if (!Number.isFinite(duration)) {
    // Streaming WebM from MediaRecorder can omit the container duration.
    // Measure the actual recorded video instead of skipping this assertion.
    const { packets } = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'packet=pts_time,duration_time', '-of', 'json', result]));
    const times = packets.filter(p => Number.isFinite(Number(p.pts_time)));
    assert.ok(times.length > 1, 'Expected multiple timestamped video packets');
    const first = Math.min(...times.map(p => Number(p.pts_time)));
    duration = Math.max(...times.map(p => Number(p.pts_time) + (Number(p.duration_time) || 0))) - first;
  }
  console.log(name, video.width, video.height, duration, 'с, видео + звук');
  return { height: video.height, duration };
}

async function run() {
  context = await chromium.launchPersistentContext('', {
    headless: true, channel: 'chromium', executablePath: process.env.CHROMIUM || undefined,
    ignoreDefaultArgs: ['--mute-audio'],
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension, '--disable-audio-output',
      '--auto-select-tab-capture-source-by-title=VE_LOCAL_TEST'],
    acceptDownloads: true, viewport: { width: 900, height: 610 },
  });
  context.setDefaultTimeout(20000);
  context.on('page', page => {
    page.on('pageerror', err => console.error('Ошибка страницы', err.message));
    page.on('console', msg => {
      if (['error', 'warning'].includes(msg.type()) && page.url().startsWith('chrome-extension:')) console.log(msg.text());
    });
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  assert.ok(await worker.evaluate(() => chrome.webRequest.onHeadersReceived.hasListeners()));
  const root = new URL(worker.url()).href.replace(/background.js$/, '');
  async function openHls(name) {
    const id = 'test-' + name;
    await worker.evaluate(({ id, url }) => chrome.storage.session.set({
      ['job:' + id]: { kind: 'HLS', title: 'Проверка ' + id, url },
    }), { id, url: base + '/' + name + '.m3u8' });
    const page = await context.newPage();
    await page.goto(root + 'save.html#' + id);
    await page.waitForFunction(() => !document.getElementById('start').hidden || document.querySelector('.error'));
    return page;
  }
  // Only the OS picker is substituted: use a real writable file in the test profile.
  await context.addInitScript(preferWebm => {
    if (location.protocol !== 'chrome-extension:') return;
    if (preferWebm) {
      const supports = MediaRecorder.isTypeSupported.bind(MediaRecorder);
      MediaRecorder.isTypeSupported = mime => mime.startsWith('video/webm') && supports(mime);
    }
    window.hasPicker = typeof window.showSaveFilePicker === 'function';
    window.showSaveFilePicker = async ({ suggestedName }) => {
      const dir = await navigator.storage.getDirectory();
      window.saved = await dir.getFileHandle(suggestedName, { create: true });
      return window.saved;
    };
    if (location.hash === '#test-fallback') window.showSaveFilePicker = undefined;
    if (location.pathname === '/popup.html' || location.hash === '#test-fallback') {
      const download = chrome.downloads.download.bind(chrome.downloads);
      chrome.downloads.download = opts => download({ ...opts, saveAs: false });
    }
  }, process.argv.includes('--webm'));
  const site = context.pages()[0];
  await site.goto(main.url + '/watch');
  await site.waitForLoadState('networkidle');
  async function popup() {
    await site.bringToFront();
    const next = context.waitForEvent('page', page => page.url().endsWith('popup.html'));
    await worker.evaluate(url => chrome.tabs.create({ url, active: false }), root + 'popup.html');
    const page = await next;
    await page.waitForFunction(() => document.getElementById('results')?.textContent !== 'Ищу видео…');
    return page;
  }
  let panel = await popup();
  await panel.locator('article').filter({ hasText: 'endpoint' }).waitFor();
  console.log(await panel.locator('body').innerText());
  await panel.locator('body').screenshot({ path: path.join(work, 'popup.png') });
  const text = await panel.locator('body').innerText();
  assert.ok(text.includes('Основной плейлист') && text.includes('DASH') && text.includes('endpoint'));
  assert.ok(text.includes('shadow.webm') && !text.includes('secret'));
  assert.equal(await panel.locator('article').count(), 5);
  for (const kind of ['HLS', 'DASH', 'record']) {
    if (kind === 'record') {
      await site.evaluate(() => { document.title = 'VE_LOCAL_TEST'; });
      const video = site.frameLocator('iframe').locator('video[src*="lesson.mp4"]');
      await video.evaluate(video => {
        video.controls = true;
        video.volume = 0.05;
        video.loop = true;
      });
      await video.click({ position: { x: 120, y: 80 } });
      await video.evaluate(video => video.play());
    }
    const newTab = context.waitForEvent('page', page => page.url().includes('save.html'));
    if (kind === 'record') await panel.locator('#record').click();
    else await panel.locator('article').filter({ hasText: kind }).locator('button').click();
    const job = await newTab;
    await job.waitForLoadState('domcontentloaded');
    assert.ok(!job.url().includes('secret'));
    assert.equal(await job.evaluate(() => window.hasPicker), true);
    await job.waitForFunction(() => !document.getElementById('start').hidden || document.querySelector('.error'));
    console.log(kind, await job.locator('body').innerText());
    if (kind !== 'record') {
      assert.equal(await job.locator('#quality option').count(), kind === 'HLS' ? 2 : 1);
      await job.screenshot({ path: path.join(work, kind + '.png') });
      if (kind === 'HLS') await job.selectOption('#quality', '1');
      await job.click('#start');
    } else {
      await job.click('#start');
      await job.click('#start');
      await job.locator('#pause').waitFor();
      await job.waitForTimeout(1200);
      await job.click('#pause');
      await job.getByText('Продолжить').click();
      await job.waitForTimeout(1000);
      await job.click('#start');
    }
    await job.waitForFunction(() => document.getElementById('status').textContent.includes('Сохранено') || document.querySelector('.error'));
    assert.match(await job.locator('#status').innerText(), /Сохранено/);
    const { height, duration } = await copyResult(job, kind + (kind === 'record' ? '.video' : '.mp4'));
    if (kind !== 'record') {
      assert.equal(height, kind === 'HLS' ? 180 : 270);
      assert.ok(Math.abs(duration - 7) < 0.15);
    }
    await job.close();
    panel = await popup();
  }
  const before = requests.filter(url => url === '/lesson.mp4').length;
  await panel.locator('article').filter({ hasText: /270p|lesson.mp4/ }).first().locator('button').click();
  let found;
  const deadline = Date.now() + 10000;
  do {
    found = await worker.evaluate(() => chrome.downloads.search({ urlRegex: 'lesson[.]mp4' }));
    if (found[0]?.state === 'complete') break;
    await site.waitForTimeout(100);
  } while (Date.now() < deadline);
  assert.ok(requests.filter(url => url === '/lesson.mp4').length > before, 'MP4 download');
  assert.equal(found[0].state, 'complete');
  assert.equal(found[0].fileSize, fs.statSync(path.join(fixtures, 'lesson.mp4')).size);
  console.log('Прямая загрузка MP4 завершена');
  await site.goto(main.url + '/empty');
  panel = await popup();
  assert.equal(await panel.locator('article').count(), 0);
  console.log('После навигации список очищен');
  await panel.close();
  await site.evaluate(() => {
    const video = document.createElement('video');
    video.preload = 'none';
    video.src = URL.createObjectURL(new Blob(['sample'], { type: 'video/webm' }));
    document.body.append(video);
    const player = document.createElement('video');
    player.preload = 'none';
    player.src = URL.createObjectURL(new MediaSource());
    document.body.append(player);
  });
  panel = await popup();
  assert.equal(await panel.locator('article').count(), 1);
  assert.match(await panel.locator('article').innerText(), /WEBM/);
  await panel.close();
  console.log('Отличили файл Blob от MediaSource');
  await site.goto(main.url + '/course');
  const player = site.frameLocator('iframe').locator('video');
  await player.click({ position: { x: 120, y: 80 } });
  await player.evaluate(async v => {
    v.volume = 0.05;
    await v.play();
    v.currentTime = 2;
  });
  panel = await popup();
  assert.equal(await panel.locator('article').count(), 1);
  assert.match(await panel.locator('.player').innerText(), /270p/);
  await panel.locator('body').screenshot({ path: path.join(work, 'player.png') });
  const captureTab = context.waitForEvent('page', p => p.url().includes('save.html'));
  await panel.getByRole('button', { name: 'Записать', exact: true }).click();
  const capture = await captureTab;
  await capture.check('#from-start');
  await capture.click('#start');
  await capture.waitForFunction(() => document.getElementById('status').textContent.includes('Сохранено') || document.querySelector('.error'));
  assert.match(await capture.locator('#status').innerText(), /Сохранено/);
  const result = await copyResult(capture, 'player.video');
  assert.equal(result.height, 270);
  assert.ok(result.duration >= 6.4 && result.duration < 8.5);
  await capture.close();
  console.log('Запись MediaSource из iframe с перемоткой и автоостановкой прошла');
  await site.frames().find(frame => frame.url() === base + '/mse').evaluate(() => fetch('/hls/playlist?signature=secret').then(r => r.text()));
  panel = await popup();
  assert.equal(await panel.locator('article').filter({ hasText: 'HLS' }).count(), 1);
  assert.ok(!(await panel.locator('body').innerText()).includes('secret'));
  const streamTab = context.waitForEvent('page', p => p.url().includes('save.html'));
  await panel.locator('article').filter({ hasText: 'HLS' }).locator('button').click();
  const stream = await streamTab;
  await stream.getByText('Сохранить MP4').click();
  await stream.getByText(/^Сохранено/).waitFor();
  const opaque = await copyResult(stream, 'opaque.mp4');
  assert.ok(Math.abs(opaque.duration - 7) < 0.15);
  await stream.close();
  console.log('Скачан HLS без расширения с типом application/octet-stream');
  for (const [name, expected] of [['protected', /DRM/], ['live', /прямой эфир/]]) {
    const job = await openHls(name);
    assert.match(await job.locator('#status').innerText(), expected);
    assert.equal(await job.locator('#start').isHidden(), true);
    await job.close();
  }
  console.log('Прямой эфир и защищённый поток распознаны');
  const fallback = await openHls('fallback');
  await fallback.click('#start');
  await fallback.getByText(/^Сохранено/).waitFor();
  const leftovers = await fallback.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    return (await Array.fromAsync(root.keys())).filter(name => name.startsWith('video-exporter-'));
  });
  assert.deepEqual(leftovers, []);
  await fallback.close();
  console.log('Загрузка без системного выбора файла завершена, временная копия удалена');
  const job = await openHls('long');
  const button = job.locator('#start');
  await button.click();
  await job.locator('#cancel').click();
  await job.getByText('Сохранение отменено.').waitFor();
  assert.equal(await job.evaluate(async () => (await window.saved.getFile()).size), 0);
  console.log('Отмена не оставила частично записанных данных');
  await button.click();
  await job.getByText('Сохранить MP4').click();
  await job.waitForFunction(() => document.getElementById('status').textContent.includes('Сохранено') || document.querySelector('.error'), null, { timeout: 60000 });
  assert.match(await job.locator('#status').innerText(), /Сохранено/);
  const { duration } = await copyResult(job, 'long.mp4');
  assert.ok(Math.abs(duration - 8121) < 0.2);
  await job.close();
  await site.goto(base + '/demo');
  await site.waitForLoadState('networkidle');
  panel = await popup();
  await panel.locator('body').screenshot({ path: path.join(work, 'demo.png') });
  await panel.close();
}
try { await run(); }
catch (error) {
  for (const page of context?.pages() || []) {
    if (page.url().includes('save.html')) console.log(await page.locator('body').innerText().catch(() => ''));
  }
  throw error;
} finally {
  await context?.close();
  main.server.close();
  cdn.server.close();
}
