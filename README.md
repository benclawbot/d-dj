# D-DJ

[![D-DJ dual-deck console banner](assets/project-house-creative-hero.webp)](https://d-dj.benclawbot.chatgpt.site/)

**A two-deck DJ console for phones and desktop browsers.** The beatgrids are the centerpiece: two stacked waveforms, a common playhead, and no virtual turntables.

[Open D-DJ](https://d-dj.benclawbot.chatgpt.site/)

## Your first mix

1. In **Library**, tap a track to load the idle deck, or tap **A** or **B** to choose the deck. Tap **•••** for credits or to remove an import. Use **+ MP3** to select your own MP3s from Files or your desktop.
2. Wait for each deck’s download, decode and beat analysis. If D-DJ can’t reliably find beat 1, you can still listen on that deck alone. For auto-sync, tap **Sync needs beat 1** to open Grid, scrub to the first beat of a bar, and choose **Set beat 1**. Your correction stays on this device.
3. Press **Play** on A, then **Play** on B. If both grids are confirmed, B matches the running deck’s tempo and enters on beat 1 of its next bar. Tap **NEXT BAR** to cancel and keep the deck’s previous cue position and speed.
4. Bring B into the mix with the channel EQ, filter and crossfader. Use cues, loops and effects to shape the transition.

## The console

- **Phase bridge:** two audio-derived waveforms, shared playhead, numbered bars, cue markers, and a seekable overview.
- **Deck controls:** play, cue, eight hot cues, beat jump, quantized loops, manual tempo and downbeat correction. Play can queue the incoming track for the next bar.
- **Mixer:** trim, dedicated High, Mid and Low KILL buttons with red indicators, bipolar filter, channel and master levels, per-channel mute and an equal-power crossfader.
- **Effects:** echo, ping-pong delay, reverb, flanger, phaser, gate, bit crush and roll, with beat division and wet/dry controls.
- **Recording:** export the stereo master as MP3. Local music remains on the device, and the installable shell does not cache the web playlist’s audio for offline listening.

**Prepare a set:** Choose **Analyze** in Library before mixing. D-DJ prepares one track at a time and saves its analysis on this device; it still needs to decode the MP3 when you load it. Use **Saved** in Pads to name hot cues, save the active loop, or recall it later. Use the **All tracks** selector for personal crates, Up Next, and History. Queue entries are loaded manually and only leave Up Next when played. These lists stay on this device. Filter by BPM and musical key; an estimated key is labeled **≈**. While a deck is playing, the library colors suggestions by tempo and available key information. The reference follows the mixer’s dominant deck. Tap **Sort → Best match** to rank suggestions, without reordering Up Next or History. Color is paired with a text label; **Close BPM** or **BPM only** does not imply a harmonic match.

**Shape transitions:** **Settings → Launch timing** offers Next bar (default), 8 bars, or 16 bars, measured from the confirmed beat grid. This is a beat-based phrase length, not automatic drop detection. Optional **Auto-gain** normalizes channel levels without moving the trim knobs. **Grid → Key lock** keeps pitch independent of tempo where AudioWorklet is available and is off when a new track loads.

BPM, kick timing, and the first beat of a bar are estimated separately on load. A fine-resolution onset pass refines the beat timing and a separate timbre-change pass checks the bar phase. Automatic analysis starts with a fixed-tempo 4/4 grid. Add manual timing anchors when a track drifts. Imported MP3s and repeating loops can have ambiguous downbeats. Use **Grid → Grid tools** to hear accented clicks over the playing deck, move beat 1 by one beat without changing BPM, or nudge the entire grid by 5 ms. Save only when it sounds right. Play waits for analysis. When the other deck is playing, Play waits for a valid next-bar launch instead of falling back to unsynced playback.

## Rehearse and prepare a set

- **Transition Lab:** From a library track’s **•••** menu, open **Transition Lab** to set mix-out and mix-in points, rehearse an 8-, 16-, or 32-bar handoff and save the settings for that ordered pair. **Preview track** lets you scrub a single track without loading a deck. Pause both decks and stop recording before listening; rehearsal plays on your normal output, never through the master recorder. Rehearsal does not launch an automated live transition.
- **Phrase marks:** In **Grid → Grid tools**, mark the clean kick, breakdown, drop or mix-out. The overview shows the marks and a countdown. Suggestions are labeled and need your confirmation.
- **Smart crates:** Save library filters for repeat use, and star a proven transition. The library shows **Worked before** without changing the order of Up Next or History. Your rules and pairs stay on this device.
- **Flexible grids:** Pause the deck, confirm beat 1, then open **Grid tools → Flexible grid** and add a timing anchor at a later bar. The deck adjusts timing between anchors using variable-speed audio, which can change pitch. Flexible grids and Key Lock or prepared stems cannot be active on the same deck. Fixed grids are unchanged.
- **Prep backup and session tracklist:** Use the backup control in **Settings** to save or restore your preparation and export a CSV setlist. Export a recording’s tracklist from **Mix recorded**. Backups do not contain your audio. On a new device, import the same original MP3s before restoring so D-DJ can match them.
- **Prepared stems:** On a paused deck, open **Pads → Stems** and import the aligned uncompressed WAV parts made by a DAW or offline separator. The mixer can change their individual levels or mute them. D-DJ validates the parts against the loaded audio, works on device, and does not separate a finished MP3 in the browser. On a computer with [Demucs](https://github.com/facebookresearch/demucs) already installed, `python -m demucs -n htdemucs --int24 "track.mp3"` is one way to prepare parts; use the exact same version of the track and import all nonempty WAVs from its output folder.

## Local music and credits

Your imported files stay in the browser on the device where you added them. The app never sends them to a server. Clearing site data can remove that device’s library. Keep your original MP3s.

The web crate has 36 DJ-length cuts, including 30 warehouse-leaning additions. See [music credits](dist/music-credits.md) for the original releases, full-length sources and licenses. These licenses do not apply to user-supplied files.

## Run locally

Run the crate sync once to fetch and checksum any audio assets not included in the Git checkout. Serve `dist/` over localhost; opening `index.html` as a file is not supported.

```sh
node scripts/sync-audio.mjs
python3 -m http.server 8080 --directory dist
```

Then visit `http://localhost:8080/`. Start audio with a tap or click. Mobile system interruptions and background playback are controlled by the browser and OS.

## Test

```sh
node tests/release-check.mjs
node --test tests/library.test.mjs
```

For catalog testing with FFmpeg, run `node tests/downbeat-catalog.mjs --all`. To score against timestamps you marked by ear, pass a JSON file keyed by track ID (`{ "bang": { "beats": [0, 0.42857], "downbeats": [0] } }`) to `node tests/evaluate-mapping.mjs marks.json`. It reports ordinary beat and bar-start timing separately; agreement with another model is not ground truth.

The [library test notes](tests/README-library.md) give the optional IndexedDB and genuine MP3 fixture setup. For the optional native playback and DSP checks, follow the dependency note in `tests/audio.mjs`.

## Design references

- [Mixxx manual: beatgrids, cueing and the mixer](https://manual.mixxx.org/2.5/en/chapters/user_interface)
- [AlphaTheta: tempo and beat-position sync](https://downloads.support.alphatheta.com/manuals/all-in-one-dj-systems/XDJ-AZ/html/en/000COV_en/Beat_Sync/Beat_Sync.htm)
- [Serato: main waveform display](https://support.serato.com/hc/en-us/articles/224969307-Main-Waveform-Display)

**Multi-touch mixing:** Hold and drag separate knobs or faders with different fingers to adjust them independently. You can turn two EQ knobs together, or move the crossfader while turning a filter. Mouse and keyboard controls still work.
