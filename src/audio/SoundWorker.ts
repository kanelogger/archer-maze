import { synthesizeBank } from './Synthesis'

// Transfer each rate separately. An early gesture can use the first bank
// even while the second is still being generated.
self.onmessage = ({ data }: MessageEvent<number[]>) => {
  for (const rate of data) {
    const bank = synthesizeBank(rate)
    const tracks = [...Object.values(bank.mono), ...bank.bows, ...bank.wind, ...bank.impulse]
    self.postMessage(bank, { transfer: tracks.map((track) => track.buffer) })
  }
}
