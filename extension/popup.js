import { bytes, filename, isStream, mergeSources, time, webUrl } from './media.js';
import { saveBlob, scanFrame } from './scan.js';

const $ = id => document.getElementById(id);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const key = 'media:' + tab.id;
const page = webUrl(tab.url);
const title = tab.title || page?.hostname || 'Видео';
$('host').textContent = page?.hostname || 'Системная страница';
$('page-title').textContent = page ? title : 'Откройте страницу с видео';
$('page-title').title = title;
let frames = [];

async function openJob(job) {
  // A signed media URL must never appear in the address bar or browser history.
  const id = crypto.randomUUID();
  await chrome.storage.session.set({ ['job:' + id]: { ...job, title } });
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL('save.html#' + id) });
    window.close();
  } catch (error) {
    await chrome.storage.session.remove('job:' + id);
    throw error;
  }
}

function report(message) {
  $('feedback').textContent = message;
  $('feedback').hidden = !message;
}

async function download(item, button) {
  report('');
  button.disabled = true;
  try {
    if (isStream(item)) return await openJob({ kind: item.kind, url: item.url });
    const name = filename(item.label || title, item.ext);
    if (item.kind === 'blob') {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [item.frameId] }, func: saveBlob, args: [item.url, name],
      });
    } else {
      await chrome.downloads.download({ url: item.url, filename: name, saveAs: true, conflictAction: 'uniquify' });
    }
    window.close();
  } catch (error) {
    if (!/cancel/i.test(error.message)) report('Не удалось начать загрузку. Запустите видео и повторите поиск.');
  } finally {
    button.disabled = false;
  }
}

function card(item) {
  const row = $('row').content.firstElementChild.cloneNode(true);
  const stream = isStream(item);
  const url = new URL(item.url);
  const host = url.hostname || page.hostname;
  const leaf = url.pathname.split('/').pop();
  let label = item.label;
  if (!label && stream && /master|manifest|multivariant/i.test(leaf)) label = 'Основной плейлист';
  if (!label && item.height) label = item.height + 'p';
  if (!label) label = item.kind === 'blob' ? 'Видео из плеера' : leaf || host;
  try { label = decodeURIComponent(label); } catch { /* Invalid percent escapes in the filename. */ }
  row.querySelector('.tag').textContent = stream ? item.kind : item.ext.toUpperCase();
  row.querySelector('strong').textContent = label;
  row.querySelector('strong').title = label;
  const details = [item.duration && time(item.duration), bytes(item.size), host].filter(Boolean).join(' · ');
  row.querySelector('small').textContent = details;
  row.querySelector('small').title = details;
  const button = row.querySelector('button');
  button.querySelector('span').textContent = stream ? 'В MP4' : 'Скачать';
  button.title = stream ? 'Выбрать качество и сохранить в MP4' : 'Сохранить видео';
  button.onclick = () => download(item, button);
  return row;
}

async function render() {
  const data = await chrome.storage.session.get(key);
  const items = mergeSources(data[key] || [], frames);
  $('sources').replaceChildren(...items.map(card));
  $('results').classList.toggle('empty', !items.length);
  $('results').textContent = items.length ? 'Найдено источников · ' + items.length
    : !page ? 'Поиск работает на обычных HTTP- и HTTPS-страницах.'
    : frames.some(frame => frame.result?.streaming)
      ? 'Плеер воспроизводит поток. Обновите страницу, запустите видео и снова откройте расширение.'
      : 'Пока нет видео. Запустите воспроизведение и нажмите кнопку обновления вверху.';
}

async function refresh() {
  report('');
  $('refresh').disabled = true;
  try {
    frames = page ? await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: scanFrame }) : [];
  } catch {
    frames = [];
    report('Браузер ограничил доступ к странице. Показаны только сетевые запросы.');
  } finally {
    $('refresh').disabled = false;
  }
  await render();
}

$('record').onclick = () => openJob({ kind: 'record' }).catch(() => report('Не удалось открыть окно записи.'));
$('refresh').onclick = refresh;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[key]) void render();
});
await refresh();
