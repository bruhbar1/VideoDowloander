import { build } from 'esbuild';
import { Resvg } from '@resvg/resvg-js';
import { zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8'));
const pkg = JSON.parse(await readFile('package.json', 'utf8'));
if (pkg.version !== manifest.version) throw new Error('Версии package.json и manifest.json не совпадают');

await mkdir('extension/icons', { recursive: true });
await mkdir('extension/vendor', { recursive: true });
await mkdir('dist', { recursive: true });

const svg = await readFile('scripts/icon.svg', 'utf8');
for (const value of [16, 32, 48, 128]) {
  const icon = new Resvg(svg, { fitTo: { mode: 'width', value } });
  await writeFile('extension/icons/' + value + '.png', icon.render().asPng());
}

const result = await build({
  stdin: { contents: [
    "export { Input, UrlSource, HLS_FORMATS, Output, Mp4OutputFormat, StreamTarget, Conversion } from 'mediabunny';",
    "export { parse as parseDash } from 'mpd-parser';",
  ].join('\n'), resolveDir: process.cwd() },
  platform: 'browser', bundle: true, minify: true, format: 'esm', target: 'chrome116',
  outfile: 'extension/vendor/media.js', legalComments: 'inline', metafile: true,
});

const packages = new Set(Object.keys(result.metafile.inputs)
  .map(path => path.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean));
const notices = [];
for (const pkg of [...packages].sort()) {
  const dir = 'node_modules/' + pkg + '/';
  const meta = JSON.parse(await readFile(dir + 'package.json', 'utf8'));
  notices.push(pkg + ' ' + meta.version + ' • https://www.npmjs.com/package/' + pkg + '/v/' + meta.version
    + '\nSource: https://registry.npmjs.org/' + pkg + '/-/' + pkg.split('/').pop() + '-' + meta.version + '.tgz\n\n'
    + await readFile(dir + 'LICENSE', 'utf8'));
}
await writeFile('extension/vendor/NOTICE.txt', notices.join('\n\n'));

// An explicit list keeps credentials, browser metadata and local files out of releases.
const paths = [
  'manifest.json', 'background.js', 'popup.html', 'popup.js', 'style.css',
  'media.js', 'scan.js', 'save.html', 'save.js', 'streams.js', 'dash.js',
  'recorder.js', 'player.js', 'staging.js', 'vendor/media.js', 'vendor/NOTICE.txt',
  'icons/16.png', 'icons/32.png', 'icons/48.png', 'icons/128.png',
].sort();
const files = {};
for (const path of paths) files[path] = await readFile('extension/' + path);
// ZIP timestamps use local calendar fields. Fix them to make repeat builds comparable.
const archive = zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) });
const sha256 = createHash('sha256').update(archive).digest('hex');
await writeFile('dist/VideoExporter.zip', archive);
await writeFile('dist/VideoExporter.zip.sha256', sha256 + '  VideoExporter.zip\n');
console.log('VideoExporter ' + manifest.version + ' · dist/VideoExporter.zip · SHA-256 ' + sha256);
