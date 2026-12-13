// Local, pre-separated audio only. No uploads, separator service or EQ substitutes.
const MiB = 1024 * 1024
const fail = message => { throw new Error(message) }
const maxInput = 320 * MiB
const fileName = file => String(file.name || '').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '').trim()
const keyFor = track => JSON.stringify([track.id, track.audioDigest || ''])
const bytes = audio => audio.length * audio.numberOfChannels * 4
const stemBytes = deck => (deck.stems || []).reduce((n, part) => n + bytes(part.buffer), 0)

// Inspect the PCM container before Web Audio makes potentially large allocations.
// Reject compressed / RF64 / malformed WAVs, including fraudulent chunk lengths.
export async function inspectWav(file) {
  if (!file?.size || file.size > maxInput) fail('Choose a nonempty WAV under 320 MB.')
  const view = new DataView(await file.slice(0, 65536).arrayBuffer())
  const tag = i => String.fromCharCode(...new Uint8Array(view.buffer, i, 4))
  const u32 = i => view.getUint32(i, true), u16 = i => view.getUint16(i, true)
  if (view.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || u32(4) + 8 > file.size)
    fail('Use uncompressed PCM or float WAV files.')
  let format
  for (let i = 12; i + 8 <= view.byteLength;) {
    const size = u32(i + 4), type = tag(i)
    i += 8
    if (i + size > file.size) fail('A WAV is incomplete. Export the stems again.')
    if (type === 'fmt ') {
      if (format || size < 16 || i + size > view.byteLength) break
      let codec = u16(i)
      if (codec === 65534 && size >= 40 && u16(i + 16) >= 22) codec = u32(i + 24)
      const channels = u16(i + 2), rate = u32(i + 4), stride = u16(i + 12), bits = u16(i + 14)
      if (channels < 1 || channels > 2 || rate < 8000 || rate > 96000 ||
          !(codec === 1 && [16, 24, 32].includes(bits) || codec === 3 && bits === 32) ||
          stride !== channels * bits / 8 || u32(i + 8) !== rate * stride)
        fail('Use mono or stereo 16/24/32-bit PCM or 32-bit float WAVs at 8–96 kHz.')
      format = {channels, rate, stride}
    } else if (type === 'data') {
      if (!format || !size || size % format.stride) break
      return {...format, frames: size / format.stride}
    }
    i += size + (size & 1)
  }
  fail('Unreadable WAV header. Export standard PCM WAVs with no cover art.')
}

export function stemLabels(files) {
  const seen = new Map()
  return files.map((file, index) => {
    const raw = fileName(file).replace(/\.wav$/i, '').slice(-60)
    const key = raw.toLowerCase().replace(/[_().-]/g,' ')
    const match = key.match(/\b(no vocals?|instrumental|accompaniment|vocals?|vox|voice|drums?|percussion|bass|music|other|guitar|piano|synths?)\b\s*$/)
    const name = match && (/^(no |accomp|instrumental)/.test(match[1]) ? 'Instrumental'
      : /^vo/.test(match[1]) ? 'Vocals' : /^drum/.test(match[1]) ? 'Drums'
      : match[1][0].toUpperCase() + match[1].slice(1))
    const label = name || raw.slice(-20) || 'Part ' + (index + 1)
    const count = (seen.get(label) || 0) + 1
    seen.set(label, count)
    return count > 1 ? label + ' ' + count : label
  })
}

// Correlate a sparse time-spanning sample of the recombined signal to the
// loaded master. The second test emphasizes transients, not just the bass.
// A valid stem export may be gain-scaled independently or have MP3 losses.
export function verifyStemMix(master, parts) {
  const end = Math.min(master.length, ...parts.map(p => p.buffer.length))
  const hop = Math.max(1, Math.ceil(end / 24000))
  const lag = Math.max(1, Math.round(master.sampleRate * .0005))
  const channels = buffer => Array.from({length: buffer.numberOfChannels}, (_, i) => buffer.getChannelData(i))
  const source = channels(master), tracks = parts.map(p => channels(p.buffer))
  const energy = tracks.map(() => 0)
  let aa = 0, bb = 0, ab = 0, da = 0, db = 0, dab = 0
  for (let ch = 0; ch < source.length; ch++) {
    const original = source[ch], data = tracks.map(t => t[ch] || t[0])
    for (let i = lag; i < end; i += hop) {
      const x = original[i], dx = x - original[i - lag]
      let y = 0, dy = 0
      for (let j = 0; j < data.length; j++) {
        const v = data[j][i]
        y += v
        dy += v - data[j][i - lag]
        energy[j] += v * v
      }
      aa += x*x; bb += y*y; ab += x*y
      da += dx*dx; db += dy*dy; dab += dx*dy
    }
  }
  if (energy.some(e => !(e > 1e-10))) fail('A stem is silent. Omit empty files and select at least two parts.')
  const similarity = ab / Math.sqrt(aa * bb), transient = dab / Math.sqrt(da * db)
  if (!(similarity >= .72 && transient >= .62))
    fail('The stems do not line up with this recording. Use every part from the same export, starting at zero.')
  return similarity
}

export async function decodeStems({ctx, master, files, available, mono = false, progress = () => {}, check = () => {}}) {
  if (files.length < 2 || files.length > 6) fail('Select 2–6 WAV stems together.')
  if (files.reduce((sum, f) => sum + f.size, 0) > maxInput) fail('This set exceeds 320 MB. Export shorter or 16-bit WAVs.')
  if (!master || master.sampleRate !== ctx.sampleRate || master.numberOfChannels > 2)
    fail('Load a mono or stereo track first.')
  const info = []
  let allocation = 0
  for (const file of files) {
    check()
    const meta = await inspectWav(file)
    if (info.length && (meta.rate !== info[0].rate || meta.frames !== info[0].frames))
      fail('All parts need the same sample rate, start and length. Include silence when exporting.')
    if (Math.abs(meta.frames / meta.rate - master.duration) > .02)
      fail('These WAVs have a different length from the track. Use the exact same edit.')
    const decoded = Math.ceil(meta.frames * ctx.sampleRate / meta.rate) * 4
    // Reserve room for the current full-rate stereo decode before downmixing.
    if (allocation + decoded * meta.channels > available || meta.channels * decoded > 180 * MiB)
      fail(mono ? 'Not enough memory. Use a shorter track or unload the other deck’s stems.'
        : 'This set is too large for stereo. Try mono or a shorter track.')
    allocation += decoded * (mono ? 1 : meta.channels)
    info.push(meta)
  }
  const labels = stemLabels(files), parts = []
  for (let i = 0; i < files.length; i++) {
    check()
    progress('Decoding ' + (i + 1) + '/' + files.length + ' · ' + labels[i])
    let buffer
    try { buffer = await ctx.decodeAudioData(await files[i].arrayBuffer()) }
    catch { fail('Could not decode ' + labels[i] + '. Try 16-bit PCM WAV.') }
    check()
    if (buffer.numberOfChannels !== info[i].channels || buffer.sampleRate !== master.sampleRate ||
        Math.abs(buffer.duration - master.duration) > .02 || (i && buffer.length !== parts[0].buffer.length))
      fail('The decoded audio does not align. Export each part with identical settings.')
    if (mono && buffer.numberOfChannels === 2) {
      const reduced = ctx.createBuffer(1, buffer.length, buffer.sampleRate)
      const a = buffer.getChannelData(0), b = buffer.getChannelData(1), out = reduced.getChannelData(0)
      for (let j = 0; j < out.length; j++) out[j] = (a[j] + b[j]) * .5
      buffer = reduced
    }
    parts.push({id: 'part-' + i, label: labels[i], buffer, level: 1, muted: false})
  }
  progress('Checking timing against the track…')
  verifyStemMix(master, parts)
  return parts
}

// Store Files, not decoded PCM. Loading a track does not auto-decode its set.
export function stemStore() {
  let dbPromise
  function connect() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const req = globalThis.indexedDB.open('d-dj-prepared-stems', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('sets')
      req.onerror = req.onblocked = () => reject(new Error('Local stem storage unavailable.'))
      req.onsuccess = () => {
        req.result.onversionchange = () => { req.result.close(); dbPromise = null }
        resolve(req.result)
      }
    }).catch(e => { dbPromise = null; throw e })
    return dbPromise
  }
  async function request(track, op, write = false) {
    const db = await connect()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sets', write ? 'readwrite' : 'readonly')
      const req = op(tx.objectStore('sets'), keyFor(track))
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error || new Error('Local stem storage unavailable.'))
    })
  }
  return {
    has: track => request(track, (s, id) => s.count(id)),
    get: track => request(track, (s, id) => s.get(id)),
    save: (track, files) => request(track, (s, id) => s.put(files, id), true),
    remove: track => request(track, (s, id) => s.delete(id), true)
  }
}

function element(tag, text, className = '') {
  const el = document.createElement(tag)
  el.className = className
  if (text) el.textContent = text
  return el
}

function strip(part, apply) {
  const row = element('div', '', 'stem-strip')
  const label = element('span', part.label)
  const slider = element('input')
  slider.type = 'range'
  slider.min = 0; slider.max = 100; slider.step = 1
  slider.setAttribute('aria-label', part.label + ' volume')
  const value = element('output')
  const mute = element('button', 'Mute', 'hardware')
  mute.setAttribute('aria-label', 'Mute ' + part.label)
  let last = Math.round((part.level || 1) * 100)
  function paint(gain) {
    if (gain) last = gain
    value.textContent = gain + '%'
    slider.value = gain
    slider.setAttribute('aria-valuetext', value.textContent)
    mute.setAttribute('aria-pressed', String(!gain))
    row.classList.toggle('is-muted', !gain)
  }
  function change(gain) { if (apply(part.id, gain / 100)) paint(gain) }
  slider.oninput = () => change(+slider.value)
  mute.onclick = () => change(+slider.value ? 0 : last)
  paint(part.muted ? 0 : last)
  row.append(label, value, mute, slider)
  return row
}

export function createPreparedStems({engine, decks, openSheet, toast, onChange = () => {}, store = stemStore()}) {
  // Decode at most one set at a time and include already-loaded stems in the cap.
  let decoding = false
  const budget = (globalThis.navigator?.deviceMemory <= 4 ? 224 : 384) * MiB
  function open(id) {
    const ui = decks[id], track = ui?.track, master = engine.decks[id]?.buffer
    if (!track || !master || ui.loading) { toast('Load a track first.'); return }
    const root = element('section', '', 'stem-bank')
    root.dataset.deck = id
    const title = element('h3', track.title)
    const status = element('p', '', 'stem-status')
    status.setAttribute('role', 'status')
    const body = element('div', '', 'stem-body')
    root.append(title, body, status)
    openSheet('Stems · ' + id, root)
    const valid = () => root.isConnected && root.closest('dialog')?.open !== false &&
      !ui.loading && ui.track === track && engine.decks[id].buffer === master
    function check() {
      if (!valid()) fail('Stem import canceled.')
      const s = engine.state(id)
      if (s.playing || s.armed || s.loading) fail('Pause deck ' + id + ' before changing the stem set.')
      if (s.keyLock || s.keyLockPending || s.flexible) fail('Turn off Key lock and the flexible grid first.')
    }
    const say = text => { if (valid()) status.textContent = text }
    const report = e => say(e?.message || 'Could not load these stems.')
    function button(label, run, style = '') {
      const b = element('button', label, 'hardware ' + style)
      b.onclick = async () => {
        if (!valid() || b.disabled) return
        b.disabled = true
        try { await run(b) } catch (e) { report(e) }
        finally { b.disabled = false }
      }
      return b
    }
    let saved = false, checked = false
    function render() {
      if (!valid()) return
      body.replaceChildren()
      const state = engine.state(id), active = state.stems || []
      const actions = element('div', '', 'stem-actions')
      if (active.length) {
        const setLevel = (name, level) => {
          if (!valid()) return false
          try { engine.setStemLevel(id, name, level); return true }
          catch (error) { report(error); return false }
        }
        for (const part of active) body.append(strip(part, setLevel))
        actions.append(button('Reset levels', () => {
          for (const part of active) setLevel(part.id, 1)
          render()
        }), button('Original mix', () => {
          if (engine.state(id).playing || engine.state(id).armed) fail('Pause this deck first.')
          engine.prepareStems(id, null); onChange(id)
          render()
          say(saved ? 'Original mix active. Load saved to use the stems again.' : 'Original mix active.')
        }))
      } else {
        body.append(element('p', 'Select all 2–6 WAVs from an external stem splitter. Use the exact track, including any silence, and the same sample rate and length for every part.'))
        const compact = element('input')
        compact.type = 'checkbox'
        const option = element('label', 'Mono · use less memory', 'stem-option')
        option.prepend(compact)
        body.append(option)
        const input = element('input')
        input.type = 'file'; input.accept = '.wav,audio/wav,audio/x-wav'; input.multiple = true; input.hidden = true
        async function load(restore) {
          check()
          if (decoding) fail('Another set is still decoding.')
          decoding = true
          for (const b of actions.children) b.disabled = true
          compact.disabled = true
          try {
            const files = restore ? await store.get(track) : Array.from(input.files)
            if (!files?.length) fail('No saved stems found. Select the WAVs again.')
            const available = budget - Object.values(engine.decks).reduce((sum, deck) => sum + stemBytes(deck), 0)
            const parts = await decodeStems({ctx:engine.ctx, master, files, available, mono:compact.checked, progress:say, check})
            check()
            engine.prepareStems(id, parts); onChange(id)
            if (!restore) {
              say('Saving audio on this device…')
              try { await store.save(track, files); saved = true }
              catch { saved = false }
            }
            render()
            say(saved ? 'Stems active. WAVs saved in this browser. Levels reset when reloaded.'
              : 'Stems active for this session only. The browser could not save the WAVs.')
          } finally {
            input.value = ''
            compact.disabled = false
            for (const b of actions.children) b.disabled = false
            decoding = false
          }
        }
        input.onchange = () => { if (input.files.length) load(false).catch(report) }
        body.append(input)
        if (saved) actions.append(button('Load saved', () => load(true), 'ivory'))
        else actions.append(button('Choose WAVs', () => { check(); input.click() }, 'ivory'))
      }
      if (saved) actions.append(button('Forget WAVs', async b => {
        if (!b.dataset.confirm) { b.dataset.confirm = '1'; b.textContent = 'Confirm delete'; return }
        await store.remove(track)
        saved = false
        render()
        say(active.length ? 'Saved WAVs deleted. Current stems remain active until unloaded.' : 'Saved WAVs deleted.')
      }, 'stem-forget'))
      body.append(actions)
      if (!active.length) {
        const note = state.playing || state.armed ? 'Pause this deck to load stems.'
          : state.keyLock || state.keyLockPending || state.flexible ? 'Turn off Key lock and the flexible grid to load stems.'
          : 'Local only · No upload. Keep the original files.'
        body.append(element('p', note, 'stem-hint'))
      }
    }
    // Finish the small metadata check before showing the chooser to avoid
    // replacing its DOM node while the native file picker is open.
    const ready = exists => {
      if (!valid() || checked) return
      checked = true
      saved = !!exists
      render()
      say(saved ? 'Saved set available on this device.' : '')
    }
    say('Checking saved WAVs…')
    store.has(track).then(ready, () => ready(false))
    setTimeout(() => ready(false), 2000)
  }
  return {open, remove: track => store.remove(track)}
}
