import test from 'node:test';
import assert from 'node:assert/strict';
import { bytes, classify, filename, fromHeaders, mergeSources, time, webUrl } from '../extension/media.js';
import { dashPlaylists } from '../extension/dash.js';
import { parse } from 'mpd-parser';

const host = 'https://player.example/';

test('URL with signatures, fragments, invalid schemes and embedded credentials', () => {
  assert.equal(webUrl(host + 'a?a=1&sig=a%2Bb#t=1').href, host + 'a?a=1&sig=a%2Bb');
  for (const bad of ['file:///notes', 'javascript:1', 'blob:https://example/a', 'https://u:p@example/a', '']) {
    assert.equal(webUrl(bad), null);
  }
});

test('extension and content type detection includes extensionless APIs', () => {
  for (const [part, mime, kind, ext] of [
    ['video.MP4?v=3', '', 'file', 'mp4'], ['watch', 'video/webm; codecs=vp9', 'file', 'webm'],
    ['watch', 'application/vnd.apple.mpegurl', 'HLS', 'mp4'], ['playlist.m3u8?x=5', 'text/plain', 'HLS', 'mp4'],
    ['watch', 'application/dash+xml', 'DASH', 'mp4'], ['watch.mpd', '', 'DASH', 'mp4'],
  ]) assert.deepEqual(classify(host + part, mime), { kind, ext });
  assert.equal(classify(host + 'watch', '', true).ext, 'mp4');
  assert.equal(classify(host + 'file.mp4', 'text/html'), null);
  assert.equal(classify(host + 'file.mp4', 'audio/mp4'), null);
  for (const part of ['init-stream0.mp4', 'chunk-stream1-00001.mp4', 'segment-1.mp4', 'part.m4s', 'abc.ts']) {
    assert.equal(classify(host + part, 'video/mp4'), null);
  }
});

test('opaque playlist routes, filename hints and alternative MIME types', () => {
  for (const part of ['hls/playlist?token=ABC', 'play?format=hls', 'watch?file=video%2Em3u8', 'video/m3u8/']) {
    assert.equal(classify(host + part, 'application/octet-stream')?.kind, 'HLS');
  }
  assert.equal(classify(host + 'watch', 'video/x-mpegurl')?.kind, 'HLS');
  assert.equal(classify(host + 'dash/manifest', 'text/plain')?.kind, 'DASH');
  for (const part of ['hls/chunk-01.ts?format=hls', 'hls/fragment', 'assets/manifest.json', 'dash/video.m4s']) {
    assert.equal(classify(host + part, 'application/octet-stream'), null);
  }
  assert.equal(classify(host + 'hls/playlist', 'application/json'), null);
});

test('partial content reports the full length', () => {
  const request = { url: host + 'raw', method: 'GET', statusCode: 206, responseHeaders: [
    { name: 'Content-Type', value: 'Video/MP4' }, { name: 'Content-Range', value: 'bytes 10-19/45000' },
    { name: 'Content-Length', value: '10' },
  ] };
  assert.equal(fromHeaders(request).size, 45000);
  assert.equal(fromHeaders({ ...request, statusCode: 403 }), null);
  assert.equal(fromHeaders({ ...request, method: 'POST' }), null);
});

test('player and network results combine, preferring master over a rendition', () => {
  const network = [{ url: host + 'movie', kind: 'file', ext: 'webm', size: 2048 }];
  const frames = [{ frameId: 7, result: { sources: [
    { url: host + 'movie#t=2', player: true, height: 720 },
    { url: host + '480.m3u8' }, { url: host + 'master.m3u8' }, { url: host + '480.m3u8' },
  ] } }];
  const list = mergeSources(network, frames);
  assert.equal(list.length, 3);
  assert.equal(list[0].size, 2048);
  assert.equal(list[0].ext, 'webm');
  assert.equal(list[0].height, 720);
  assert.equal(list[1].url, host + 'master.m3u8');
});

test('safe filenames and readable durations', () => {
  assert.equal(filename(' ../Урок №1 | Фильм?.MP4 ', 'mp4'), 'Урок №1 Фильм.mp4');
  assert.equal(filename('con', 'webm'), '_con.webm');
  assert.equal(filename('...', 'mp4'), 'Видео.mp4');
  assert.ok(Buffer.byteLength(filename('😀'.repeat(250), 'mp4')) < 190);
  assert.equal(time(8121), '2:15:21');
  assert.equal(time(6.99), '00:06');
  assert.equal(bytes(1024), '1 КБ');
});

test('DASH refuses live and protected streams before parsing', () => {
  assert.throws(() => dashPlaylists('<MPD type="dynamic"/>', host, parse), /LIVE/);
  assert.throws(() => dashPlaylists('<MPD><ContentProtection/></MPD>', host, parse), /PROTECTED/);
});

test('DASH SegmentList preserves absolute URLs and byte ranges', () => {
  const xml = '<MPD type="static" mediaPresentationDuration="PT4S"><Period><AdaptationSet mimeType="video/mp4">'
    + '<Representation id="1" bandwidth="100000" width="320" height="180"><BaseURL>vid/</BaseURL>'
    + '<SegmentList duration="2"><Initialization sourceURL="f.mp4" range="0-99"/>'
    + '<SegmentURL media="f.mp4" mediaRange="100-149"/><SegmentURL media="f.mp4" mediaRange="150-299"/>'
    + '</SegmentList></Representation></AdaptationSet></Period></MPD>';
  const { url, playlists } = dashPlaylists(xml, host + 'movie.mpd', parse);
  const reference = playlists.get(url).trim().split('\n').at(-1);
  assert.match(playlists.get(reference), /BYTERANGE="100@0"/);
  assert.match(playlists.get(reference), /#EXT-X-BYTERANGE:150@150/);
  assert.ok(playlists.get(reference).includes(host + 'vid/f.mp4'));
});
