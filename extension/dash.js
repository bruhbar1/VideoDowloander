import { webUrl } from './media.js';

// mpd-parser expands SegmentTemplate/SegmentTimeline/SegmentList into absolute
// fragment URLs. Expose that index as in-memory HLS playlists to the same muxer.
function mediaPlaylist(track) {
  if (!track.segments?.length || track.sidx) throw new Error('DASH_SEGMENTS');
  const range = r => r.length + '@' + r.offset;
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-TARGETDURATION:' + Math.max(1, Math.ceil(track.targetDuration || 10))];
  let previousMap = '';
  for (const segment of track.segments) {
    if (segment.discontinuity) lines.push('#EXT-X-DISCONTINUITY');
    if (segment.map?.resolvedUri) {
      const init = webUrl(segment.map.resolvedUri);
      if (!init) throw new Error('DASH_SEGMENTS');
      const map = '#EXT-X-MAP:URI="' + init.href + '"'
        + (segment.map.byterange ? ',BYTERANGE="' + range(segment.map.byterange) + '"' : '');
      if (map !== previousMap) lines.push(map);
      previousMap = map;
    }
    const url = webUrl(segment.resolvedUri);
    if (!url || !(segment.duration > 0) || !Number.isFinite(segment.duration)) throw new Error('DASH_SEGMENTS');
    lines.push('#EXTINF:' + segment.duration + ',');
    if (segment.byterange) lines.push('#EXT-X-BYTERANGE:' + range(segment.byterange));
    lines.push(url.href);
  }
  return lines.concat('#EXT-X-ENDLIST', '').join('\n');
}

export function dashPlaylists(xml, manifestUri, parse) {
  if (/<(?:\w+:)?ContentProtection\b/i.test(xml)) throw new Error('PROTECTED');
  if (/<MPD\b[^>]*\btype\s*=\s*['"]dynamic['"]/i.test(xml)) throw new Error('LIVE');
  if (/<!DOCTYPE/i.test(xml) || /\br\s*=\s*["']\d{6,}/.test(xml)) throw new Error('DASH_SEGMENTS');
  const mpd = parse(xml, { manifestUri });
  if (!mpd.endList) throw new Error('LIVE');
  if (!mpd.playlists.length) throw new Error('NO_VIDEO');
  const base = 'https://video-exporter.invalid/' + crypto.randomUUID() + '/';
  const playlists = new Map();
  const master = ['#EXTM3U', '#EXT-X-VERSION:7'];
  const groups = new Map();
  for (const [id, group] of Object.entries(mpd.mediaGroups.AUDIO || {})) {
    const key = 'group' + groups.size;
    let count = 0;
    for (const rendition of Object.values(group)) {
      const audio = rendition.playlists?.filter(p => p.segments?.length)
        .sort((a, b) => b.attributes.BANDWIDTH - a.attributes.BANDWIDTH)[0];
      if (!audio) continue;
      const uri = base + key + '-' + count++ + '.m3u8';
      const language = /^[a-zA-Z-]+$/.test(rendition.language) ? rendition.language : 'und';
      master.push('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="' + key + '",NAME="Audio ' + count
        + '",LANGUAGE="' + language + '",DEFAULT=' + (rendition.default ? 'YES' : 'NO')
        + ',AUTOSELECT=YES,URI="' + uri + '"');
      playlists.set(uri, mediaPlaylist(audio));
    }
    if (!count) throw new Error('DASH_SEGMENTS');
    groups.set(id, key);
  }
  for (const [i, track] of mpd.playlists.entries()) {
    const { BANDWIDTH, RESOLUTION, AUDIO } = track.attributes;
    const uri = base + 'video-' + i + '.m3u8';
    const group = groups.get(AUDIO) || groups.values().next().value;
    master.push('#EXT-X-STREAM-INF:BANDWIDTH=' + (Number(BANDWIDTH) || 1)
      + (RESOLUTION ? ',RESOLUTION=' + Number(RESOLUTION.width) + 'x' + Number(RESOLUTION.height) : '')
      + (group ? ',AUDIO="' + group + '"' : ''), uri);
    playlists.set(uri, mediaPlaylist(track));
  }
  const url = base + 'master.m3u8';
  playlists.set(url, master.join('\n') + '\n');
  return { url, playlists };
}
