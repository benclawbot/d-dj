// A single transport voice backed by simultaneous AudioBufferSourceNodes.
// Use the same Web Audio clock for all channels, including loops and rolls.
export function stemSource(ctx, stems, rate, loop) {
  const parts = stems.map(({id, buffer, level, muted}) => {
    const node = ctx.createBufferSource(), trim = ctx.createGain()
    node.buffer = buffer
    node.playbackRate.value = rate
    if (loop) {
      node.loop = true
      node.loopStart = loop.start
      node.loopEnd = loop.end
    }
    trim.gain.value = muted ? 0 : level
    node.connect(trim)
    return {id, node, trim}
  })
  let pending = parts.length
  const voice = {
    onended: null,
    playbackRate: {
      setValueAtTime(value, t) {
        for (const {node} of parts) node.playbackRate.setValueAtTime(value, t)
      }
    },
    connect(output) {
      for (const {trim} of parts) trim.connect(output)
      return output
    },
    start(when, offset) {
      for (const {node} of parts) node.start(when, offset)
    },
    stop(when) {
      for (const {node} of parts) node.stop(when)
    },
    disconnect() {
      for (const {node, trim} of parts) {
        node.onended = null
        node.disconnect()
        trim.disconnect()
      }
    },
    setStemLevel(id, value) {
      const part = parts.find(p => p.id === id)
      if (!part || !Number.isFinite(value)) return
      const gain = part.trim.gain, t = ctx.currentTime
      gain.cancelScheduledValues(t)
      gain.setValueAtTime(gain.value, t)
      gain.linearRampToValueAtTime(Math.max(0, Math.min(1, value)), t + .006)
    }
  }
  for (const {node} of parts) node.onended = () => {
    if (--pending === 0) voice.onended?.()
  }
  return voice
}
