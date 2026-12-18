import { bytes, filename, time } from './media.js';
import { recordTab, recordingFormat } from './recorder.js';
import { recordPlayer } from './player.js';
import { inspectStream, saveStream } from './streams.js';
import { temporaryFile, cleanStaleFiles, exportFile } from './staging.js';

const $ = id => document.getElementById(id);
const meter = document.querySelector('progress');
const start = $('start');
const pause = $('pause');
const cancel = $('cancel');
const quality = $('quality');
const audio = $('audio');
const key = 'job:' + location.hash.slice(1);
const job = (await chrome.storage.session.get(key))[key];
if (job) await chrome.storage.session.remove(key);
const player = job?.kind === 'player';
const recording = player || job?.kind === 'record';
const staged = !window.showSaveFilePicker;
let controller, media, format, handle, temp;
let busy = false;

window.addEventListener('beforeunload', event => {
  if (busy) {
    event.preventDefault();
    event.returnValue = true;
  }
});
window.addEventListener('pagehide', () => {
  controller?.abort();
  media?.input.dispose();
});

const messages = {
  EXPIRED: 'Откройте расширение на странице с видео и выберите источник заново.',
  UNSUPPORTED: 'В этом браузере нет выбора файла для потоковой записи. Откройте расширение в настольном Chrome или Edge.',
  PROTECTED: 'Поток защищён. Расширение не снимает DRM.',
  LIVE: 'Это прямой эфир. Для него доступна запись вкладки в реальном времени.',
  NO_VIDEO: 'В этом источнике нет видео. Выберите основной плейлист или другой источник.',
  CODEC: 'Браузер не поддерживает нужный формат видео или звука. Попробуйте другое качество.',
  DASH_SEGMENTS: 'Этот тип DASH пока не поддерживается. Нужен статический поток с отдельными фрагментами.',
  MANIFEST: 'Сервер не вернул подходящий плейлист. Обновите страницу с видео и повторите поиск.',
  TAB_REQUIRED: 'В окне доступа выберите вкладку браузера с видео.',
  PLAYER_GONE: 'Плеер был закрыт или заменён. Вернитесь на страницу и снова откройте расширение.',
  PLAYER_PAUSED: 'Запустите видео в исходной вкладке и повторите запись.',
  PLAYER_DENIED: 'Браузер не разрешил захват видеодорожки. Для обычного видео выберите «Записать вкладку» в расширении.',
  CANNOT_SEEK: 'Плеер не разрешил перемотку. Снимите отметку «Перемотать видео» и повторите запись.',
  SLOW_DISK: 'Не удалось записать данные достаточно быстро. Выберите другой диск.',
  RECORD: 'Браузер прервал запись. Попробуйте «Записать вкладку» в расширении.',
  EMPTY: 'Получен пустой файл. Запустите видео и попробуйте снова.',
  NotAllowedError: 'Не получено разрешение на запись или сохранение файла.',
  NotReadableError: 'Браузер не смог получить изображение вкладки. Повторите выбор.',
  QuotaExceededError: 'Недостаточно свободного места для видео.',
  TimeoutError: 'Сервер долго не отвечает. Повторите попытку.',
};

function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}

function action(button, label, handler) {
  button.disabled = false;
  button.textContent = label;
  button.onclick = handler;
  button.hidden = false;
}

function hideControls() {
  for (const id of ['start', 'pause', 'cancel', 'options', 'meter', 'note', 'rewind']) $(id).hidden = true;
}

function failed(error) {
  busy = false;
  hideControls();
  media?.input.dispose();
  media = undefined;
  const canceled = controller?.signal.aborted || error.name === 'AbortError';
  const http = error.message.match(/HTTP (\d{3})/);
  const reason = messages[error.message] || messages[error.name]
    || (http ? 'Сервер ответил кодом ' + http[1] + '. Проверьте доступ и заново откройте видео.'
      : 'Не удалось сохранить видео. Проверьте доступ к источнику и место на диске. Попробуйте основной плейлист.');
  status(canceled ? 'Сохранение отменено.' : reason, !canceled);
  if (!['EXPIRED', 'UNSUPPORTED', 'PROTECTED', 'LIVE', 'DASH_SEGMENTS', 'NO_VIDEO'].includes(error.message)) {
    action(start, 'Повторить', prepare);
  }
  action(cancel, 'Закрыть', () => window.close());
}

function showAudio() {
  const { sound, duration } = media.choices[quality.selectedIndex];
  audio.replaceChildren(...sound.map((a, i) => {
    const lang = a.language && a.language !== 'und' ? a.language.toUpperCase() : '';
    return new Option([lang, a.name].filter(Boolean).join(' · ') || 'Дорожка ' + (i + 1), i);
  }));
  if (!sound.length) audio.add(new Option('Без звука'));
  audio.disabled = sound.length < 2;
  status((duration ? 'Длительность ' + time(duration) + '. ' : '') + (sound.length
    ? 'Видео и звук будут сохранены в одном MP4 без перекодирования.'
    : 'В этом источнике нет звука. Для видео со звуком проверьте основной плейлист.'));
}

async function prepare() {
  hideControls();
  controller = new AbortController();
  handle = undefined;
  try {
    if (!job) throw new Error('EXPIRED');
    $('title').textContent = job.title;
    $('origin').textContent = player ? 'Запись плеера · ' + job.height + 'p'
      : recording ? 'Запись вкладки' : job.kind + ' → MP4  ·  ' + new URL(job.url).hostname;
    if (staged) {
      if (!navigator.storage?.getDirectory) throw new Error('UNSUPPORTED');
      await cleanStaleFiles();
      $('note').textContent = 'Будет создана временная копия в браузере. Оставьте вкладку открытой до окончания загрузки.';
      $('note').hidden = false;
    }
    if (recording) {
      format = recordingFormat();
      if (player) {
        $('note').textContent = 'Не закрывайте вкладку с видео и эту страницу до завершения записи.'
          + (staged ? ' Для временной копии понадобится свободное место.' : '');
        status('В файл ' + format.ext.toUpperCase() + ' попадут видео и доступный звук из плеера. '
          + 'Запись идёт в реальном времени до конца видео или нажатия «Завершить запись». Оставьте обе вкладки открытыми.');
        $('rewind').hidden = !(job.duration && job.seekable);
        action(start, staged ? 'Начать запись' : 'Выбрать файл и записать', chooseFile);
        return;
      }
      status((staged ? 'Выберите' : 'Сначала укажите, куда сохранить ' + format.ext.toUpperCase() + '. Затем выберите')
        + ' вкладку с плеером и включите передачу звука. В запись попадёт всё видимое содержимое этой вкладки.');
      action(start, staged ? 'Выбрать вкладку и записать' : 'Выбрать файл', chooseFile);
      return;
    }
    status('Проверяю качество и звуковые дорожки…');
    action(cancel, 'Отменить', () => controller.abort());
    media = await inspectStream(job, controller.signal);
    controller.signal.throwIfAborted();
    quality.replaceChildren(...media.choices.map((choice, i) => {
      const rate = choice.bitrate ? ' · ' + (choice.bitrate / 1000000).toFixed(1).replace('.', ',') + ' Мбит/с' : '';
      return new Option(choice.width + ' × ' + choice.height + rate, i);
    }));
    quality.disabled = media.choices.length === 1;
    quality.onchange = showAudio;
    showAudio();
    $('options').hidden = false;
    cancel.hidden = true;
    action(start, 'Сохранить MP4', chooseFile);
  } catch (error) { failed(error); }
}

async function chooseFile() {
  start.disabled = true;
  const ext = format?.ext || 'mp4';
  try {
    if (staged) {
      temp = await temporaryFile();
      handle = temp.handle;
      return await writeVideo();
    }
    handle = await window.showSaveFilePicker({
      suggestedName: filename(job.title, ext),
      types: [{ description: 'Видео ' + ext.toUpperCase(), accept: { ['video/' + ext]: ['.' + ext] } }],
    });
    if (recording && !player) {
      status('После выбора вкладки запись начнётся сразу. Для завершения вернитесь сюда или остановите показ в браузере.');
      action(start, 'Выбрать вкладку и записать', writeVideo);
    } else await writeVideo();
  } catch (error) {
    if (error.name === 'AbortError') start.disabled = false;
    else failed(error);
  }
}

function streamProgress(fraction, seconds, size) {
  meter.value = fraction;
  $('percent').textContent = Math.floor(fraction * 100) + ' %';
  $('stats').textContent = [time(seconds), bytes(size)].filter(Boolean).join(' · ');
}

function recordProgress(seconds, size, hasAudio, state, videoPaused) {
  if (state === 'inactive') return;
  const paused = state === 'paused';
  $('percent').textContent = time(seconds) + (player && job.duration ? ' / ' + time(job.duration) : '');
  $('stats').textContent = bytes(size);
  pause.textContent = paused ? 'Продолжить' : 'Пауза';
  pause.hidden = start.hidden = false;
  if (player) {
    const sound = hasAudio ? ' со звуком.' : '. Звуковая дорожка недоступна.';
    status(paused ? 'Запись приостановлена. Воспроизведение в плеере продолжается.'
      : videoPaused ? 'Плеер на паузе. Продолжите воспроизведение в исходной вкладке.'
        : 'Идёт запись плеера' + sound);
    return;
  }
  status((paused ? 'На паузе' : 'Идёт запись') + (hasAudio ? ' со звуком.' : ' без звука. Включите передачу звука при выборе вкладки.'));
}

async function finish(size) {
  const name = staged ? filename(job.title, format?.ext || 'mp4') : handle.name;
  if (staged) {
    start.hidden = true;
    status('Временный файл готов. Выберите, куда его скачать.');
    try {
      await exportFile(handle, name);
    } catch {
      status('Загрузка прервана. Можно ещё раз сохранить готовый файл, пока вкладка открыта.', true);
      action(start, 'Скачать файл', () => finish(size));
      return;
    }
    await temp.remove();
  }
  busy = false;
  status('Сохранено · ' + name + ' · ' + bytes(size));
  action(start, 'Готово', () => window.close());
}

async function writeVideo() {
  hideControls();
  busy = true;
  $('note').hidden = $('meter').hidden = false;
  meter.hidden = recording;
  streamProgress(0, 0, 0);
  status(player ? 'Подключаюсь к плееру…' : recording ? 'Выберите вкладку с плеером…' : 'Сохраняю видео на диск…');
  let file;
  try {
    file = await handle.createWritable();
    let size;
    if (recording) {
      start.textContent = 'Завершить запись';
      start.disabled = pause.disabled = false;
      const controls = { stop: start, pause };
      size = player
        ? await recordPlayer(job, file, format, controls, recordProgress, $('from-start').checked)
        : await recordTab(file, format, controls, recordProgress);
    } else {
      action(cancel, 'Отменить', () => {
        cancel.disabled = true;
        status('Останавливаю сохранение…');
        controller.abort();
      });
      const { track, sound } = media.choices[quality.selectedIndex];
      size = await saveStream(media.input, track, sound[audio.selectedIndex]?.track, file, controller.signal, streamProgress);
    }
    hideControls();
    status('Завершаю сохранение…');
    await file.close();
    media?.input.dispose();
    await finish(size);
  } catch (error) {
    await file?.abort().catch(() => {});
    await temp?.remove();
    failed(error);
  }
}

await prepare();
