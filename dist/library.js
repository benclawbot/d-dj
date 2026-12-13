// D-DJ • device-local crate. Files never leave the browser. Metadata and audio
// live in separate stores, so rendering a long list does not read its MP3s.
import { validateAnchors } from './flexible-grid.js?v=16';
const DB_NAME = 'd-dj-library';
const MANIFEST = new URL('./playlist.json?v=16', import.meta.url);
const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 256);
const norm = s => clean(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const number = (n, low, high) => (n !== null && n !== '' && Number.isFinite(+n) && +n >= low && +n <= high ? +n : undefined);
const toId = t => typeof t === 'string' ? t : t?.id;
const kb = 1024;
const GRID_REVISION = 2;

function safeURL(raw, root) {
  if (typeof raw !== 'string' || !raw.trim()) return;
  try {
    const url = new URL(raw, root);
    if (!url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.origin === new URL(root).origin))) return url.href;
  } catch { /* Ignore malformed catalog fields. */ }
}

// Only accept catalog fields we display/use, never raw markup or script URLs.
export function parsePlaylist(json, root = MANIFEST) {
  const rows = Array.isArray(json) ? json : json?.tracks;
  if (!Array.isArray(rows)) throw new Error('Invalid web playlist.');
  const tracks = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const url = safeURL(row.url, root);
    const title = clean(row.title);
    if (!url || !title) continue;
    const id = clean(row.id) || url;
    if (id.startsWith('local:') || tracks.has(id)) continue;
    const item = {
      id, title, artist: clean(row.artist) || 'Unknown artist', source:'web', url,
      bpm: number(row.bpm, 30, 300) ?? null, duration: number(row.duration, 0.01, 86400) ?? null,
      key: clean(row.key), genre: clean(row.genre), license: clean(row.license),
      credit: clean(row.credit || row.attribution), artwork: safeURL(row.artwork, root),
      sourceUrl: safeURL(row.sourceUrl, root), licenseUrl: safeURL(row.licenseUrl, root),
      downloadUrl: safeURL(row.downloadUrl, root)
    };
    const offset = number(row.offset, -60, item.duration ?? 86400);
    if (offset !== undefined) item.offset = offset;
    const confidence=number(row.confidence,0,1);
    if (confidence !== undefined) item.confidence=confidence;
    if (row.gridStatus === 'tempo-only' || row.gridStatus === 'kick-checked') item.gridStatus=row.gridStatus;
    if (typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(row.sha256)) item.audioDigest = row.sha256.toLowerCase();
    // The engine verifies the actual bytes before honoring this grid.
    if (row.gridStatus === 'bar-checked' && item.audioDigest && item.bpm && offset !== undefined
      && url.startsWith(new URL('music/',root).href)) item.gridStatus='bar-checked';
    tracks.set(id, item);
  }
  return [...tracks.values()];
}

function synchsafe(a,i) { return (a[i]&127)*2097152+(a[i+1]&127)*16384+(a[i+2]&127)*128+(a[i+3]&127); }
function text(bytes, format='iso-8859-1') {
  try { return clean(new TextDecoder(format).decode(bytes).split('\0')[0]); }
  catch { return ''; }
}

function id3Frames(bytes, v) {
  const meta = {};
  const tags = { TIT2:'title',TT2:'title',TPE1:'artist',TP1:'artist',TKEY:'key',TKE:'key',TBPM:'tagBpm',TBP:'tagBpm',TLEN:'tagLength',TLE:'tagLength' };
  let at = 10;
  if (v !== 2 && bytes[5]&64) at += v === 4 ? synchsafe(bytes,10) : 4 + new DataView(bytes.buffer).getUint32(10);
  const short = v === 2, header = short ? 6 : 10;
  while (at + header <= bytes.length) {
    const name = text(bytes.subarray(at, at+(short?3:4)));
    if (!/^[A-Z0-9]{3,4}$/.test(name)) break;
    const length = v === 4 ? synchsafe(bytes, at+4) :
      short ? (bytes[at+3]<<16)+(bytes[at+4]<<8)+bytes[at+5] : new DataView(bytes.buffer).getUint32(at+4);
    at += header;
    if (length <= 0 || at + length > bytes.length) break;
    if (tags[name] && length < 8192) {
      const encoding = bytes[at], data = bytes.subarray(at+1, at+length);
      const format = ['iso-8859-1', data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-16le', 'utf-16be', 'utf-8'][encoding];
      if (format) meta[tags[name]] = text(data, format);
    }
    at += length;
  }
  return meta;
}

// Reject bogus ".mp3" files without decoding whole tracks during import.
// Verify adjacent MPEG Layer III frames, including VBR and MPEG 2/2.5.
function frame(a,i) {
  if (a[i] !== 255 || (a[i+1]&0xe6) !== 0xe2) return;
  const ver = a[i+1] >> 3 & 3, rate = a[i+2] >> 2 & 3, code = a[i+2] >> 4, pad = a[i+2] >> 1 & 1;
  if (ver === 1 || rate === 3 || code < 1 || code > 14) return;
  const bps = (ver === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
    [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[code] * 1000;
  const hz = [44100,48000,32000][rate] / (ver === 3 ? 1 : ver === 2 ? 2 : 4);
  return {hz, size:Math.floor((ver===3 ? 144 : 72)*bps/hz)+pad, samples:ver===3?1152:576};
}
function verifyAudio(bytes) {
  for (let i = 0; i+4 <= bytes.length; i++) {
    const first = frame(bytes,i);
    if (!first || frame(bytes,i+first.size)?.hz !== first.hz) continue;
    // Xing/Info contains the frame count on both CBR and VBR LAME encodes.
    for (let j=i+4; j < i+45 && j+12 <= bytes.length; j++) {
      if ((bytes[j] === 88 || bytes[j] === 73) && ['Xing','Info'].includes(text(bytes.subarray(j,j+4))) && bytes[j+7]&1) {
        const frames = new DataView(bytes.buffer).getUint32(j+8);
        return number(frames * first.samples / first.hz, 0.01, 86400);
      }
    }
    return;
  }
  throw new Error('No readable MP3 audio. Try a different file.');
}

async function read(file, start, len) { return new Uint8Array(await file.slice(start, start+len).arrayBuffer()); }
export async function inspectMP3(file) {
  if (!file?.size) throw new Error('Empty file.');
  const raw = await read(file,0,10);
  const tag = text(raw.subarray(0,3)) === 'ID3' && raw[3] >= 2 && raw[3] <= 4;
  const start = tag ? synchsafe(raw,6) + 10 : 0;
  if (start >= file.size) throw new Error('Incomplete MP3 file.');
  // A malicious tag length or multi-megabyte cover should not exhaust memory.
  const meta = tag ? id3Frames(await read(file,0,Math.min(start,256*kb)), raw[3]) : {};
  if ((!meta.title || !meta.artist) && file.size >= 128) {
    const tail = await read(file,file.size-128,128);
    if (text(tail.subarray(0,3)) === 'TAG') {
      meta.title ||= text(tail.subarray(3,33));
      meta.artist ||= text(tail.subarray(33,63));
    }
  }
  const duration = verifyAudio(await read(file,start,64*kb));
  const base = clean(file.name?.replace(/\.mp3$/i,'')) || 'Untitled';
  const parts = base.split(/\s+[-–—]\s+/);
  const artist = parts.length > 1 ? parts.shift() : '';
  return {
    title: meta.title || parts.join(' - '), artist: meta.artist || artist || 'Unknown artist',
    duration: duration ?? (number(meta.tagLength, 10, 86400000) / 1000 || null),
    key: meta.key || '', bpm: number(meta.tagBpm,30,300) ?? null,
    size: file.size, source:'local', fileName: clean(file.name)
  };
}

// Hash in bounded chunks so even large imports don't require a second full
// copy in memory. Byte-identical downloads deduplicate under different names.
async function fileId(file) {
  if (!globalThis.crypto?.subtle) return 'local:' + Date.now() + '-' + Math.random().toString(36).slice(2);
  const chunk = 2*kb*kb, pieces = new Uint8Array(Math.ceil(file.size/chunk)*32);
  for (let i=0; i < file.size; i+=chunk) {
    const hash = await crypto.subtle.digest('SHA-256', await read(file,i,chunk));
    pieces.set(new Uint8Array(hash),i/chunk*32);
  }
  const full = new Uint8Array(await crypto.subtle.digest('SHA-256',pieces));
  return 'local:' + [...full].map(n=>n.toString(16).padStart(2,'0')).join('');
}

function openDB(indexed) {
  return new Promise((resolve,reject)=>{
    if (!indexed) { reject(new Error('Storage unavailable.')); return; }
    const req = indexed.open(DB_NAME,1);
    let abandoned = false;
    const timeout = setTimeout(()=>{ abandoned = true; reject(new Error('Storage timeout.')); }, 4000);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('tracks',{keyPath:'id'});
      db.createObjectStore('blobs');
    };
    req.onerror = req.onblocked = () => { abandoned = true; clearTimeout(timeout); reject(new Error('Storage unavailable.')); };
    req.onsuccess = () => {
      const db = req.result;
      clearTimeout(timeout);
      if (abandoned) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

// Wait for transaction commit, not request success: quotas are often enforced
// between these events. A failed write leaves neither metadata nor orphan audio.
function transaction(db, stores, mode, fn) {
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(stores,mode);
    let request;
    tx.onabort = () => reject(tx.error || new Error('Write failed.'));
    tx.oncomplete = () => resolve(request?.result);
    try { request = fn(name=>tx.objectStore(name)); }
    catch (err) { try { tx.abort(); } catch {} reject(err); }
  });
}
const warning = 'Device storage is unavailable. Imported MP3s will last only until you close or refresh this page.';

export class TrackLibrary {
  constructor(options={}) {
    this.options = options;
    this.tracks = new Map();
    this.session = new Map();
    this.listeners = new Set();
    this.error = '';
    this._queue = Promise.resolve();
  }
  subscribe(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
  _notify() {
    for (const fn of this.listeners) { try { fn(); } catch (e) { console.error('Crate refresh failed.',e); } }
  }
  init() {
    return this._ready ||= this._init();
  }
  async _init() {
    if (this.options.serviceWorker !== false && globalThis.navigator?.serviceWorker && globalThis.isSecureContext) {
      navigator.serviceWorker.register(new URL('./sw.js', import.meta.url)).catch(()=>{});
    }
    const [storage, web] = await Promise.allSettled([this._open(),this._web()]);
    // Keep startup order deterministic, irrespective of network/cache timing.
    const warnings = [];
    if (web.status === 'fulfilled') {
      for (const t of web.value) this.tracks.set(t.id,t);
    } else warnings.push('Web playlist unavailable. Your own MP3s still work.');
    if (storage.status === 'fulfilled') {
      // IndexedDB getAll returns hash-key order, not the phone's selection order.
      for (const t of storage.value.sort((a,b)=>(a.added||0)-(b.added||0))) {
        if (t.source === 'local') {
          if (t.gridRevision !== GRID_REVISION) {delete t.manualGrid;delete t.anchors;}
          else if(t.manualGrid){try{t.anchors=validateAnchors(t,t.anchors??[]);}catch{delete t.anchors;}}
          this.tracks.set(t.id,t);
        } else {
          const live = this.tracks.get(t.id);
          const sameAudio = live && live.url === t.url && live.audioDigest === t.audioDigest;
          // Automatic analysis from older visits must never overwrite a corrected catalog grid.
          if (sameAudio && t.gridRevision === GRID_REVISION && t.analysis?.manualGrid === true) {
            const bpm=number(t.analysis.bpm,35,320),offset=number(t.analysis.offset,-60,live.duration??86400);
            if(bpm===undefined || offset===undefined) continue;
            let anchors=[];
            try {anchors=validateAnchors({bpm,offset,duration:live.duration},t.analysis.anchors??[]);}
            catch { /* Keep the prior fixed correction if an old record is damaged. */ }
            Object.assign(live,{bpm,offset,anchors,manualGrid:true,confidence:1,downbeatConfidence:1});
          }
        }
      }
    } else warnings.push(warning);
    this.error = warnings.join(' ');
    this._notify();
    return this;
  }
  async _open() {
    const db = await openDB('indexedDB' in this.options ? this.options.indexedDB : globalThis.indexedDB);
    this.db = db;
    return transaction(db,['tracks'],'readonly',s=>s('tracks').getAll());
  }
  async _web() {
    const signal = new AbortController();
    const timeout = setTimeout(()=>signal.abort(),5000);
    try {
      const root = this.options.manifest || MANIFEST;
      const response = await (this.options.fetch || fetch)(root,{signal:signal.signal});
      if (!response.ok) throw new Error('Web playlist unavailable.');
      return parsePlaylist(await response.json(),root);
    } finally { clearTimeout(timeout); }
  }
  list(query='',source='all') {
    const terms = norm(query).split(/\s+/).filter(Boolean);
    return [...this.tracks.values()].filter(t => {
      if (source !== 'all' && t.source !== source) return false;
      if (!terms.length) return true;
      const text = [t.title,t.artist,t.fileName,t.genre,t.key,t.bpm].map(norm).join(' ');
      return terms.every(term => text.includes(term));
    });
  }
  async getSource(item) {
    await this.init();
    const id = toId(item), track = this.tracks.get(id);
    if (track?.source === 'web') return track.url;
    if (track && this.session.has(id)) return this.session.get(id);
    if (track && this.db) {
      const value = await transaction(this.db,['blobs'],'readonly',s=>s('blobs').get(id));
      if (value instanceof Blob) return value;
      if (value instanceof ArrayBuffer) return new Blob([value],{type:'audio/mpeg'});
    }
    throw new Error('This track is no longer available. Import it again.');
  }
  importFiles(input,progress) {
    const files = Array.from(input || []); // Snapshot before the file input is cleared.
    const work = this._queue.then(()=>this._import(files,progress));
    this._queue = work.catch(()=>{});
    return work;
  }
  async _import(files,progress) {
    await this.init();
    const out = {added:[],duplicates:0,errors:[],temporary:0};
    for (const [i,file] of files.entries()) {
      const name = clean(file?.name) || 'Audio file';
      try {
        const meta = await inspectMP3(file);
        const id = await fileId(file);
        if (this.session.has(id)) { out.duplicates++; continue; }
        let track = {...meta,id,added:Date.now()};
        try {
          if (!this.db) throw new Error(warning);
          // The in-memory list may be stale after another tab removes an MP3.
          // Check both records in one transaction, without reading the audio.
          let duplicate = false;
          const save = async audio => {
            let writeError;
            try {
              await transaction(this.db,['tracks','blobs'],'readwrite',s=>{
                const tracks=s('tracks'), blobs=s('blobs');
                const row=tracks.get(id), present=blobs.count(id);
                present.onsuccess=()=>{
                  // Requests run in issue order within this transaction.
                  try {
                    if (row.result) {
                      track=row.result;
                      if (track.gridRevision !== GRID_REVISION) {delete track.manualGrid;delete track.anchors;}
                    } else tracks.add(track);
                    if (!present.result) blobs.add(audio,id);
                    duplicate=!!row.result && !!present.result;
                  } catch (err) {
                    writeError=err;
                    present.transaction.abort();
                  }
                };
              });
            } catch (err) { throw writeError || err; }
          };
          try { await save(file); }
          catch (err) {
            // Some Safari versions can store ArrayBuffers but not Blobs.
            if (err.name !== 'DataCloneError') throw err;
            await save(await file.arrayBuffer());
          }
          if (duplicate) { this.tracks.set(id,track); out.duplicates++; continue; }
        } catch (err) {
          track.temporary = true;
          this.session.set(id,file);
          out.temporary++;
          const msg = err.name === 'QuotaExceededError' ?
            'Not enough device space. Some files are available only for this session.' : warning;
          if (!out.errors.includes(msg)) out.errors.push(msg);
        }
        this.tracks.set(id,track);
        out.added.push(track);
      } catch (err) {
        out.errors.push(name + ': ' + (err.name === 'NotReadableError' ? 'The phone could not read the selected file.' : err.message || 'Could not import this MP3.'));
      } finally {
        try { progress?.(i+1,files.length,name); } catch { /* Progress is optional. */ }
      }
    }
    this._notify();
    return out;
  }
  async update(item,values={}, {reportDurability=false}={}) {
    await this.init();
    const id = toId(item), track = this.tracks.get(id);
    if (!track) return reportDurability?false:undefined;
    const analysis = {};
    for (const [key,min,max] of [['bpm',35,320],['duration',0.01,86400],['offset',-60,86400],['confidence',0,1]]) {
      const val = number(values[key],min,max);
      if (val !== undefined) analysis[key] = val;
    }
    if (clean(values.key)) analysis.key = clean(values.key);
    const manual = values.manualGrid === true && analysis.bpm !== undefined && analysis.offset !== undefined;
    if (manual) Object.assign(analysis,{manualGrid:true,confidence:1,downbeatConfidence:1,gridRevision:GRID_REVISION,
      anchors:validateAnchors({...analysis,duration:analysis.duration??track.duration},values.anchors??[])});
    if (!manual && (track.source === 'web' || track.manualGrid === true)) return track;
    const next = {...track,...analysis};
    let durable=false;
    if (this.db && !next.temporary) {
      const db = this.db;
      try {
        await transaction(db,['tracks'],'readwrite',s=>{
          const store = s('tracks');
          if (next.source === 'web') {
            // Save analysis, not stale catalog data, and never save a remote URL as audio.
            store.put({id,source:'web',url:next.url,audioDigest:next.audioDigest,gridRevision:GRID_REVISION,
              analysis:{bpm:next.bpm,offset:next.offset,anchors:next.anchors,manualGrid:true}});
          } else {
            const req = store.get(id);
            req.onsuccess = () => {
              const saved=req.result;
              if (!saved) return;
              // Two loads can finish in any order, even in separate tabs.
              // Don't let an old automatic scan replace a newer user correction.
              if (!manual && saved.manualGrid && saved.gridRevision === GRID_REVISION) {
                Object.assign(analysis,saved);
                return;
              }
              store.put({...saved,...analysis});
            };
          }
        });
        durable=true;
      } catch { this.error = 'Crate changes could not be saved on this device.'; }
    }
    if (!this.tracks.has(id)) return;
    Object.assign(track,analysis);
    this._notify();
    return reportDurability?durable:track;
  }
  async restoreGrids(entries) {
    await this.init();
    if(!Array.isArray(entries))throw new Error('Invalid grid backup.');
    if(!entries.length)return true;
    if(!this.db)throw new Error('Device storage is unavailable.');
    const changed=new Set();
    const rows=entries.map(({track:ref,bpm,offset,anchors=[],duration})=>{
      const track=this.tracks.get(toId(ref));
      if(!track||track.temporary||changed.has(track.id)||!Number.isFinite(bpm)||bpm<35||bpm>320||
          !Number.isFinite(offset)||offset<-60||offset>(track.duration??86400)||
          (ref?.audioDigest && ref.audioDigest!==track.audioDigest))
        throw new Error('A backup grid does not match an available track.');
      changed.add(track.id);
      const fixed={bpm,offset,manualGrid:true,confidence:1,downbeatConfidence:1,gridRevision:GRID_REVISION};
      const length=track.duration??number(duration,.01,86400);
      if(length!==undefined)fixed.duration=length;
      fixed.anchors=validateAnchors(fixed,anchors);
      return {track,fixed};
    });
    await transaction(this.db,['tracks'],'readwrite',get=>{
      const store=get('tracks');
      for(const {track,fixed} of rows){
        if(track.source==='web'){
          store.put({id:track.id,source:'web',url:track.url,audioDigest:track.audioDigest,
            gridRevision:GRID_REVISION,analysis:fixed});
        }else{
          const req=store.get(track.id);
          req.onsuccess=()=>{if(!req.result){store.transaction.abort();return;}store.put({...req.result,...fixed});};
        }
      }
    });
    for(const {track,fixed} of rows)Object.assign(track,fixed);
    this._notify();
    return true;
  }
  async remove(item) {
    await this.init();
    const id = toId(item), track = this.tracks.get(id);
    if (track?.source !== 'local') return false;
    if (!track.temporary) {
      await transaction(this.db,['tracks','blobs'],'readwrite',s=>{
        s('tracks').delete(id);
        s('blobs').delete(id);
      });
    }
    this.session.delete(id);
    this.tracks.delete(id);
    this._notify();
    return true;
  }
}

export const library = new TrackLibrary();
export default library;
