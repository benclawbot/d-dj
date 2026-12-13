# Beat mapping: pulse timing is not bar numbering

D-DJ keeps an explicit fixed-tempo 4/4 grid for its browser scheduler. It estimates the tempo, places the recurring drum attacks, then checks which of the four beats starts the bar. A second, independent timbre/arrangement vote can support the first; unresolved or conflicting evidence is not a reason to guess at an automatic mix. Manual fixes still take precedence.

## Offline reference checks

We compared [MochaMix's Queen Mary analyzer](https://github.com/monteslu/mochamix/tree/main/packages/dsp-wasm), [Beat This! small0](https://github.com/CPJKU/beat_this#available-models), and independent per-band audio measurements on these seven exact bundled MP3s. The reference engines were **only used offline**, not shipped or used as ground truth. The browser follows the independent onset and bar-phase methods in this repository, with no model download.

| Excerpt | What the comparison established |
| --- | --- |
| Bang | The 250–1000 Hz attack recurs near 0 ms; the old +190 ms anchor tracked a delayed bass rise. Strong arrangement changes favor beat phase 0 when measured against those attacks. The candidate engines did not agree on every bar. |
| Saint Nicholas | Upper attack near 0 ms; repeated arrangement changes support the existing reviewed origin. |
| Perseverance | Upper attack near 0 ms; independent bar candidates did not agree throughout. |
| Where's the Milk? | Upper attack near 0 ms; bar votes varied, so a close beat-onset result alone does not verify the bar count. |
| Let's Sway | The mid attack and offbeat highs favor different timing hypotheses across reference methods. |
| Breaking Point | Both reference methods tend to favor the same bar phase, but disagree on its exact timing. |
| Why Can't We Be | Midrange attack near 0 ms; bar votes vary with the tracker. |

All measurements above are relative to the excerpt's tempo lattice, not independent listener annotations. The catalog regression checks sample-rate changes, inserted silence and a one-beat crop. To report errors separately against listening-verified timestamps, use `node tests/evaluate-mapping.mjs marks.json`, as shown in the README.

## By ear

Start the deck, then choose **Grid → Grid tools → Hear grid clicks**. The high click marks beat 1. Move **Beat 1 earlier/later** to change which numbered beat starts the bar, or **±5 ms** to move all clicks without changing tempo. Nothing is stored until **Save grid**. Grid clicks go to the listening output only, not the recording.
