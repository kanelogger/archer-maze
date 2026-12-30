import { describe, expect, it } from 'vitest'
import {
  InvalidReplay, MATCH_TICKS, MAX_PITCH, MIN_PITCH, ReplayRecorder, replaySolo,
  type SoloInput,
} from '../core/soloReplay'

function run(count: number, flags = 4, yaw = 0, pitch = 0) {
  const data = new DataView(new ArrayBuffer(20))
  data.setUint16(0, count)
  data.setUint16(2, flags)
  data.setFloat64(4, yaw)
  data.setFloat64(12, pitch)
  return btoa(String.fromCharCode(...new Uint8Array(data.buffer)))
}

describe('solo replay format', () => {
  it('compresses idle ticks, records interruptions and refuses truncated games', () => {
    const recorder = new ReplayRecorder()
    recorder.interrupt()
    recorder.record()
    expect(() => recorder.encode()).toThrow('Incomplete match')
    for (let i = 1; i < MATCH_TICKS; i++) recorder.record()
    const encoded = recorder.encode()
    expect(atob(encoded)).toBe(atob(run(1, 1028)) + atob(run(MATCH_TICKS - 1)))
  })

  it('fits an entire match even with fresh input on every tick', () => {
    const recorder = new ReplayRecorder()
    const keys: SoloInput = {
      f: 1, r: -1, yaw: 0, pitch: 0, pressed: false, held: false, release: false,
      evade: false, jump: false, cancel: false,
    }
    for (let i = 0; i < MATCH_TICKS; i++) {
      keys.yaw = i / 1234
      keys.pitch = i % 2 ? MAX_PITCH : MIN_PITCH
      recorder.record(keys)
    }
    const encoded = recorder.encode()
    expect(encoded.length).toBe(480000)
    expect(replaySolo(0xffffffff, 'archer', encoded).tick).toBe(MATCH_TICKS)
  })

  it('rejects malformed, nonfinite, nonsensical and unbounded recordings', () => {
    const bad = [
      '', '!!', 'AAAA', 'A'.repeat(480004), run(0), run(17999), run(18001), run(65535),
      run(18000, 9), run(18000, 2048), run(18000, 4 | 128 | 16), run(18000, 4 | 32),
      run(18000, 4 | 16), run(18000, 4 | 64),
      run(18000, 4, NaN), run(18000, 4, Infinity), run(18000, 4, 0, -Infinity),
      run(18000, 4, 1e12), run(18000, 4, 0, MAX_PITCH + .001), run(18000, 4, 0, MIN_PITCH - .001),
    ]
    for (const replay of bad) expect(() => replaySolo(1, 'archer', replay)).toThrow(InvalidReplay)
    expect(() => replaySolo(1, 'assassin', run(18000, 4 | 128))).toThrow(InvalidReplay)
  })
})
