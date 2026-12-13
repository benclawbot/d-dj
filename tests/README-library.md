# D-DJ library checks

Use Node 22 or newer. The browser app itself needs no npm install.

```sh
node --test tests/library.test.mjs
```

The standard run exercises the manifest parser, MP3 frame validation, offline
fallback, session-only storage, duplicate detection, search and quota errors.
Two integration cases are skipped unless supplied with IndexedDB and real MP3s.

## Reproduce the full seven-test run

Run the following from the repository root in a POSIX shell. The test-only
polyfill installs into a fresh temporary directory. FFmpeg needs the libmp3lame
encoder. It makes four short synthesized sine waves, never private music or
commercial samples.

```sh
set -eu
work=$(mktemp -d)
npm install --prefix "$work" --no-save --no-audit --no-fund --ignore-scripts fake-indexeddb@6.2.4
for hz in 44100 22050 11025 48000; do
  ffmpeg -v error -f lavfi -i "sine=frequency=809:sample_rate=$hz:duration=1.02" \
    -metadata title='Sélénité' -metadata artist='Jen ø' \
    -metadata TBPM=133 -metadata TKEY='8A' -c:a libmp3lame -q:a 4 "$work/$hz.mp3"
done
DDJ_IDB_POLYFILL="$work/node_modules/fake-indexeddb/build/esm/index.js" \
DDJ_MP3_FIXTURES="$work/44100.mp3:$work/22050.mp3:$work/11025.mp3:$work/48000.mp3" \
node --test tests/library.test.mjs
printf 'Temporary fixtures and test dependency: %s\n' "$work"
```

Expect seven passes, no skips. Remove the temporary directory when done.
This covers the IndexedDB API with an emulator, not actual phone storage policy.
For a device check, use **Library → + MP3**, select several tracks, and try
**My MP3s → A** or **B**. Reload in the same browser, confirm the tracks are
still present, and remove a test import from its title sheet. The original
files on the phone must be untouched. Browser storage can be cleared or
evicted, so keep the original files. The service worker caches the app shell,
not your personal library or the web tracks.
