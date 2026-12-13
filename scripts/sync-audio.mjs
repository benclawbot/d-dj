/** Fetch the larger CC-licensed crate from the production Site for a local checkout. */
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET_ORIGIN = 'https://d-dj.benclawbot.chatgpt.site/';
const base = new URL('../dist/', import.meta.url);
const tracks = JSON.parse(await readFile(new URL('playlist.json', base), 'utf8'));
if (!Array.isArray(tracks)) throw Error('Invalid playlist');
const hash = data => createHash('sha256').update(data).digest('hex');
let index = 0;
async function fetchTrack() {
  for (;;) {
    const track = tracks[index++];
    if (!track) return;
    if (!/^music\/[a-z0-9_-]+\.mp3$/i.test(track.url) || !/^[a-f0-9]{64}$/.test(track.sha256)) {
      throw Error('Invalid catalog entry: ' + track.id);
    }
    const path = fileURLToPath(new URL(track.url, base));
    const data = await readFile(path).catch(e => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (data && hash(data) === track.sha256) continue;
    const response = await fetch(new URL(track.url, ASSET_ORIGIN), {
      redirect:'error', signal:AbortSignal.timeout(60000)
    });
    if (!response.ok) throw Error('Could not fetch ' + track.title + ': HTTP ' + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (hash(bytes) !== track.sha256) throw Error('Checksum mismatch: ' + track.title);
    await mkdir(dirname(path), {recursive:true});
    const temp=path+'.part';
    try {await writeFile(temp,bytes);await rename(temp,path);}
    finally {await rm(temp,{force:true});}
    console.log('Verified '+track.artist+' — '+track.title);
  }
}
await Promise.all(Array.from({length:4},fetchTrack));
console.log('All catalog audio is verified.');
