// One worker per deck load. The host only sends another PCM chunk after we
// return the previous buffers, bounding memory even on a slow phone.
import { createScanner } from './engine.js?v=14'

let scanner, hints
const progress = (stage, value) => self.postMessage({type:'progress', stage, value})

self.onmessage = async ({data:{init, channels, count, end}}) => {
  try {
    if (init) {
      scanner = createScanner(init)
      hints = init.hints
    }
    scanner.scan(channels[0], channels[1], count)
    if (!end) {
      self.postMessage({type:'more', channels}, channels.map(x => x.buffer))
      return
    }
    const result = await scanner.finish(hints, () => true, progress, true)
    const {peaks, peaksLow, peaksHigh} = result
    self.postMessage({type:'result', result}, [peaks.buffer, peaksLow.buffer, peaksHigh.buffer])
  } catch {
    self.postMessage({type:'error'})
  }
}
