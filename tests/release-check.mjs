// Run with node tests/release-check.mjs. No network or browser required.
// This is a packaging gate, not a replacement for listening and device QA.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, posix } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const dir = fileURLToPath(new URL('../dist/', import.meta.url));
const errors = new Set();
function check(ok, why) { if (!ok) errors.add(why); return ok; }
const files = new Set();
function scan(subdir = '') {
  for (const item of readdirSync(join(dir, subdir), { withFileTypes: true })) {
    const path = posix.join(subdir, item.name);
    if (!check(!item.isSymbolicLink(), 'Symlink in release: ' + path)) continue;
    if (item.isDirectory()) scan(path);
    else if (item.isFile()) files.add(path);
  }
}
scan();
const read = path => files.has(path) ? readFileSync(join(dir, path), 'utf8') : '';
function json(path) {
  try { return JSON.parse(read(path)); }
  catch { check(false, 'Missing or invalid ' + path); return null; }
}
const mustShip = [
  'index.html', 'app.js', 'style.css', 'engine.js', 'library.js',
  'sw.js', 'manifest.webmanifest', 'playlist.json', 'music-credits.md',
  'session-tap.js', 'session-encoder.js', 'vendor/lamejs.js', 'vendor/NOTICE.txt',
  'vendor/GPL-3.0.txt', 'vendor/LGPL-3.0.txt', 'type/DMMono-OFL.txt', 'type/DMSans-OFL.txt'
];
for (const path of mustShip) check(files.has(path), 'Missing ' + path);

function asset(path, raw) {
  if (/^(?:data:|#)/i.test(raw)) return;
  if (!check(!/^(?:[a-z][\w+.-]*:|\/\/)/i.test(raw), path + ': expected a bundled asset: ' + raw)) return;
  const normalized = posix.normalize(raw.startsWith('/') ? raw.slice(1) : posix.join(posix.dirname(path), raw.split(/[?#]/)[0]));
  check(files.has(normalized), path + ': unresolved asset ' + normalized);
}

const html = read('index.html');
for (const [test, name] of [
  [/<!doctype html>/i, 'HTML doctype'], [/<html\b[^>]*\blang=["']en["']/i, 'document language'],
  [/<title>[^<]*D-DJ/i, 'D-DJ page title'], [/<meta\b[^>]*width=device-width/i, 'mobile viewport'],
  [/<main\b/i, 'main landmark'], [/<h1\b/i, 'main heading'],
  [/<script\b[^>]*type=["']module["'][^>]*app\.js/i, 'module entry point'],
  [/<input\b(?=[^>]*\btype=["']file["'])(?=[^>]*\bmultiple)(?=[^>]*\.mp3)[^>]*>/i, 'multi-file MP3 input']
]) check(test.test(html), 'index.html: missing ' + name);
check(!/user-scalable\s*=\s*(no|0)/i.test(html), 'Do not block browser zoom');
const ids = new Set();
for (const [, id] of html.matchAll(/\sid=["']([^"']+)["']/gi)) {
  check(!ids.has(id), 'Duplicate HTML ID ' + id);
  ids.add(id);
}
for (const [, list] of html.matchAll(/\s(?:aria-controls|aria-labelledby|for)=["']([^"']+)["']/gi)) {
  for (const id of list.split(/\s+/)) check(ids.has(id), 'Missing HTML target ' + id);
}
for (const [, tag] of html.matchAll(/<(script\b[^>]*|link\b[^>]*|img\b[^>]*)>/gi)) {
  const url = /\s(?:href|src)=["']([^"']+)["']/i.exec(tag)?.[1];
  if (url) asset('index.html', url);
}
for (const [, ref] of read('style.css').matchAll(/url\(["']?([^)"']+)["']?\)/gi)) asset('style.css', ref);

const manifest = json('manifest.webmanifest');
if (manifest) {
  check(manifest.display === 'standalone' || manifest.display === 'fullscreen', 'Expected installable display mode');
  check(/D-DJ/i.test(manifest.name), 'Manifest name missing');
  for (const size of [192, 512]) {
    const icon = manifest.icons?.find(icon => icon.sizes?.split(' ').includes(size+'x'+size));
    if (check(icon?.src, 'Missing icon: ' + size)) {
      asset('manifest.webmanifest', icon.src);
      const path = posix.normalize(icon.src);
      if (files.has(path) && path.endsWith('.png')) {
        const data = readFileSync(join(dir, path));
        check(data.length >= 24 && data.readUInt32BE(0) === 0x89504e47 &&
          data.readUInt32BE(16) === size && data.readUInt32BE(20) === size, 'Invalid icon dimensions: ' + path);
      }
    }
  }
}

for (const path of files) {
  check(statSync(join(dir,path)).size > 0, 'Empty release file: ' + path);
  check(!/(^|\/)(?:\.|node_modules\/|__pycache__\/|backup\b|secrets?\b|qa[-.]|test[-.])|\.(?:pem|key|p12|sqlite|zip|tar|log|bak|map)$/i.test(path), 'Unexpected private or debug asset: ' + path);
  if (/\.(?:js|mjs|css|html|json|webmanifest|md|txt|svg)$/i.test(path)) {
    const src = read(path);
    check(!/(?:-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-proj-)[a-zA-Z0-9_-]{20,}|file:\/\/\/|\/workspace\/shared\/|\/home\/agent\/)/.test(src), 'Possible credential or local path in ' + path);
    if (!path.endsWith('.js') || path.startsWith('vendor/')) continue;
    const syntax = spawnSync(process.execPath, ['--check', join(dir,path)], { encoding:'utf8' });
    check(syntax.status === 0, 'JavaScript syntax: ' + path + ' ' + syntax.stderr);
    for (const [, ref] of src.matchAll(/(?:\bfrom\s*|\b(?:import|fetch|addModule|URL|Worker|importScripts|register)\s*\(?\s*)["']((?:\.\.?\/|\/)[^"']+)["']/g)) {
      asset(path, ref);
    }
    if (path === 'sw.js') {
      for (const [, ref] of src.matchAll(/["']((?:\.\/)?[\w@./-]+\.(?:html|js|webmanifest|png|svg|css|json|woff2?|txt|md))["']/g)) asset(path, ref);
    }
  }
}

// Guard against packaging a syntactically valid but truncated controller or
// missing engine integration. These checks are deliberately static; interaction
// tests and the audio tests exercise semantics independently.
const controller = read('app.js');
for (const call of ['library.importFiles','library.getSource','engine.load','engine.toggleAutoPlay',
  'engine.crossfade','engine.record','engine.stopRecording','engine.setFX']) {
  check(controller.includes(call + '('), 'Missing UI integration: ' + call);
}
check(/requestAnimationFrame\s*\(/.test(controller), 'Missing waveform update loop');
const raw = json('playlist.json');
const tracks = Array.isArray(raw) ? raw : raw?.tracks || [];
const credits = read('music-credits.md');
const shipped = new Set(), idsSeen = new Set(), digests = new Set();
const ffmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const ffprobe = spawnSync('ffprobe', ['-version']).status === 0;
const library = files.has('library.js') ? await import('../dist/library.js') : null;
if (library && raw) check(library.parsePlaylist(raw, 'https://example.org/playlist.json').length === tracks.length,
  'Some playlist records disappear in the actual app');
check(tracks.length >= 2, 'Provide at least two bundled tracks to mix');
for (const track of tracks) {
  const { id, title, artist, url, bpm, duration, offset, license, licenseUrl, sourceUrl, downloadUrl } = track;
  if (!check(typeof id === 'string' && !!id.trim() && !id.startsWith('local:'), 'Invalid or local-only track ID')) continue;
  check(!idsSeen.has(id), 'Duplicate track ID ' + id);
  idsSeen.add(id);
  check([title, artist, license].every(value => typeof value === 'string' && value.trim()), id + ': missing title/artist/license');
  for (const [key, value] of Object.entries({ sourceUrl, licenseUrl, downloadUrl })) {
    check(/^https:\/\/[^\s/@]+\//i.test(value), id + ': missing or invalid ' + key);
  }
  check(/^https:\/\/creativecommons\.org\/(?:publicdomain\/zero\/1\.0|licenses\/by\/(?:3\.0|4\.0))\//i.test(licenseUrl), id + ': review redistribution license');
  check(credits.includes(title) && credits.includes(sourceUrl) && credits.includes(licenseUrl) && credits.includes(downloadUrl), id + ': missing credits or source links');
  check(Number.isFinite(bpm) && bpm >= 30 && bpm <= 300, id + ': invalid BPM');
  check(Number.isFinite(duration) && duration > 0, id + ': invalid duration');
  check(Number.isFinite(offset) && offset >= -60 && offset < duration, id + ': invalid grid offset');
  if (track.confidence !== undefined) check(Number.isFinite(track.confidence) && track.confidence >= 0 && track.confidence <= 1, id + ': invalid grid confidence');
  if (!check(/^(?:\.\/)?music\/[\w.-]+\.mp3$/i.test(url), id + ': invalid or nonlocal MP3 path')) continue;
  const path = posix.normalize(url);
  check(!shipped.has(path), id + ': duplicate recording path');
  shipped.add(path);
  if (!check(files.has(path), id + ': missing MP3 ' + path)) continue;
  const bytes = readFileSync(join(dir,path));
  check(bytes.length > 4096 && (bytes.toString('ascii',0,3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2)), id + ': invalid MP3 header');
  const digest = createHash('sha256').update(bytes).digest('hex');
  check(track.sha256 === digest, id + ': audio differs from the credited release file');
  check(/^[a-f0-9]{64}$/.test(track.sourceSha256), id + ': missing original source fingerprint');
  const editBpm = track.editBpm ?? bpm;
  check(Number.isFinite(editBpm) && editBpm >= 30 && editBpm <= 300, id + ': invalid edit BPM');
  check(Number.isInteger(track.bars) && track.bars > 0 && Math.abs(duration - track.bars * 240 / editBpm) < 0.01,
    id + ': claimed bars and tempo do not match the cut duration');
  check(!digests.has(digest), id + ': byte-for-byte duplicate MP3');
  digests.add(digest);
  if (library) {
    try { await library.inspectMP3(new Blob([bytes], {type:'audio/mpeg'})); }
    catch (e) { check(false, id + ': rejected by import validator: ' + e.message); }
  }
  if (ffprobe) {
    const out = spawnSync('ffprobe', ['-v','error','-show_entries','format=duration:stream=codec_name,channels','-of','json',join(dir,path)], { encoding:'utf8' });
    if (check(out.status === 0, id + ': ffprobe rejected audio')) {
      const info = JSON.parse(out.stdout);
      check(info.streams.some(s => s.codec_name === 'mp3' && s.channels === 2), id + ': expected stereo MP3');
      check(Math.abs(+info.format.duration-duration) < 1, id + ': duration mismatch');
    }
  }
}
for (const path of files) {
  if (/\.(?:mp3|wav|flac|ogg|opus|m4a|aac|aiff|webm|mp4|caf|pcm)$/i.test(path) || path.startsWith('music/')) {
    check(shipped.has(path), 'Unlisted audio (possible user data): ' + path);
  }
}
// Exercise the real encoder, including its resampler, without browser automation.
// Feed different tones into L/R and decode its actual MP3 using an independent
// decoder. This catches silent files, swapped/merged channels and speed errors.
async function roundtrip(rate) {
  let done, failure;
  const previous = globalThis.self;
  try {
    globalThis.self = { postMessage(msg) {
      if (msg.type === 'done') done = msg.blob;
      if (msg.type === 'error') failure = msg.message;
    }};
    await import('../dist/session-encoder.js?testRate=' + rate);
    const send = data => self.onmessage({data});
    send({type:'init', rate});
    const duration = 1.5, length = rate * duration;
    for (let start = 0; start < length; start += 4096) {
      const size = Math.min(length-start,4096);
      const tone = hz => Float32Array.from({length:size}, (_,i) =>
        0.42 * Math.sin(2*Math.PI*hz*(start+i)/rate));
      send({type:'pcm', l:tone(440), r:tone(880)});
    }
    send({type:'finish'});
    if (failure || !done || done.type !== 'audio/mpeg') throw Error(failure || 'Missing MP3');
    const decode = spawnSync('ffmpeg', ['-v','error','-i','pipe:0','-f','f32le','-ar','48000','-ac','2','pipe:1'],
      {input:Buffer.from(await done.arrayBuffer())});
    if (decode.status !== 0) throw Error('MP3 decoding failed');
    const x = new Float32Array(decode.stdout.buffer,decode.stdout.byteOffset,decode.stdout.length/4);
    if (Math.abs(x.length/96000-duration) > .09) throw Error('Unexpected playback duration');
    // Analyze one second away from encoder padding.
    for (const channel of [0,1]) {
      let crossings = 0, power = 0;
      for (let i=12000; i<60000; i++) {
        const index = i*2 + channel;
        if (x[index]>0 && x[index-2]<=0) crossings++;
        power += x[index] ** 2 / 48000;
      }
      if (Math.abs(crossings-[440,880][channel])>2 || !(power>.04 && power<.13))
        throw Error('Wrong frequency or level on channel ' + channel);
    }
  } finally {
    if (previous === undefined) delete globalThis.self;
    else globalThis.self = previous;
  }
}
if (files.has('session-encoder.js') && ffmpeg) {
  for (const rate of [44100,48000,96000]) {
    try { await roundtrip(rate); }
    catch (error) { check(false, 'MP3 recording at ' + rate + ' Hz: ' + error.message); }
  }
} else console.log('Skipped MP3 roundtrip: encoder or ffmpeg unavailable.');
// Optional longer regression: exercise tempo detection *without* catalog hints,
// as though all the tracks were imported independently from a local library.
if (process.argv.includes('--rhythm') && files.has('engine.js')) {
  if (check(ffmpeg, 'Install FFmpeg for --rhythm')) {
    const {analyzeBuffer} = await import('../dist/engine.js');
    for (const track of tracks) {
      const path = posix.normalize(track.url);
      if (!shipped.has(path) || !files.has(path)) continue;
      const decode = spawnSync('ffmpeg', ['-v','error','-i',join(dir,path),'-f','f32le','-ac','1','-ar','44100','pipe:1'],
        {maxBuffer:128*1024*1024});
      if (!check(decode.status === 0, 'Cannot decode for rhythm QA: ' + path)) continue;
      const bytes = decode.stdout;
      const samples = new Float32Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/4);
      const result = await analyzeBuffer({sampleRate:44100, numberOfChannels:1, getChannelData:()=>samples,
        length:samples.length, duration:samples.length/44100});
      console.log(track.id + ': detected ' + result.bpm + ' BPM, confidence ' + result.confidence.toFixed(2));
      if (track.confidence === undefined) check(Math.abs(result.bpm-track.bpm) <= .1 && result.confidence >= .13, 'Tempo mismatch or low confidence: ' + path);
      else if (Math.abs(result.bpm-track.bpm) > .4 || result.confidence < .13)
        console.log('  Catalog tempo is an estimate; compare by ear and adjust the beatgrid as needed.');
    }
  }
}
if (errors.size) {
  console.error([...errors].map(line => 'FAIL: ' + line).join('\n'));
  process.exitCode = 1;
} else {
  console.log('D-DJ release checks passed: ' + files.size + ' assets, ' + tracks.length + ' tracks, ' + ids.size + ' HTML IDs; ' +
    (ffprobe ? 'ffprobe verified stereo and duration.' : 'ffprobe unavailable; MP3 header and parser checks only.'));
}
