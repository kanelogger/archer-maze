import { afterEach, expect, it, vi } from 'vitest'
import { SoundEngine } from '../audio/SoundEngine'
import { cues, synthesizeBank, type SampleBank } from '../audio/Synthesis'
import { bowBodies } from '../audio/BowBody'

const channelCount = cues.length + bowBodies.length + 4 + 4 // Four alternate swishes, stereo wind and stereo room impulse.

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

// Capture all native upload requests without opening a device or fetching WAVs.
function harness(rate: number) {
  const channels: Float32Array[] = []
  const node = () => ({
    threshold: {},
    ratio: {},
    attack: {},
    release: {},
    gain: {},
    connect<T>(target: T) {
      return target
    },
    getFloatTimeDomainData() {},
  })
  const opened = vi.fn()
  vi.stubGlobal(
    'AudioContext',
    class {
      constructor() {
        opened()
      }
      sampleRate = rate
      destination = node()
      createGain = node
      createDynamicsCompressor = node
      createAnalyser = node
      createWaveShaper = node
      async resume() {}
      async close() {}
      createBuffer(count: number, length: number, actual: number) {
        expect(actual).toBe(rate)
        const block = Array.from({ length: count }, () => new Float32Array(length))
        channels.push(...block)
        return { getChannelData: (i: number) => block[i] }
      }
    },
  )
  let worker!: Worker
  const stop = vi.fn(),
    send = vi.fn()
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        worker = this as unknown as Worker
      }
      terminate = stop
      postMessage = send
    },
  )
  const deliver = (data: unknown) => worker.onmessage!(new MessageEvent('message', { data }))
  return { sound: new SoundEngine(), channels, opened, stop, send, deliver }
}

it.each([44100, 48000])('transfers every worker channel unchanged to a %i Hz device', async (rate) => {
  const { sound, channels, opened, stop, send, deliver } = harness(rate)
  const done = sound.prime()
  expect(await sound.prime()).toBe(false)
  expect(send).toHaveBeenCalledExactlyOnceWith([48000, 44100])
  const transferred: number[] = []
  vi.stubGlobal('self', {
    postMessage(bank: SampleBank, options: StructuredSerializeOptions) {
      deliver(structuredClone(bank, options))
      const all = [...Object.values(bank.mono), ...bank.bows, ...bank.wind, ...bank.impulse]
      expect(all.every((track) => track.byteLength === 0)).toBe(true)
      transferred.push(bank.rate)
    },
  })
  await import('../audio/SoundWorker')
  self.onmessage!(new MessageEvent('message', { data: send.mock.calls[0][0] }))
  expect(await done).toBe(true)
  expect(transferred).toEqual([48000, 44100])
  expect(stop).toHaveBeenCalledOnce()
  expect(opened).not.toHaveBeenCalled()
  expect(sound.stats().preparedRates).toEqual(transferred)
  sound.unlock()
  sound.unlock()
  expect(opened).toHaveBeenCalledOnce()
  expect(sound.stats()).toMatchObject({ preparedRates: [], usedPreparedRate: rate })
  expect(await sound.prime()).toBe(false)
  // Bitwise comparison also distinguishes +0 from -0, without a tolerance.
  const prepared = channels.splice(0)
  const immediate = new SoundEngine()
  immediate.unlock()
  expect(prepared).toHaveLength(channelCount)
  expect(channels).toHaveLength(prepared.length)
  prepared.forEach((track, i) => {
    const a = new Uint32Array(track.buffer),
      b = new Uint32Array(channels[i].buffer)
    expect(a.length).toBe(b.length)
    expect(a.every((sample, j) => sample === b[j])).toBe(true)
  })
  immediate.dispose()
  sound.dispose()
})

it.each([
  { device: 48000, ready: 0, used: 0 },
  { device: 48000, ready: 1, used: 48000 },
  { device: 44100, ready: 1, used: 0 },
  { device: 32000, ready: 2, used: 0 },
])(
  'starts at $device Hz with $ready banks, without waiting or resampling',
  async ({ device, ready, used }) => {
    const { sound, opened, stop, channels, deliver } = harness(device)
    const task = sound.prime()
    for (const rate of [48000, 44100].slice(0, ready)) deliver(synthesizeBank(rate))
    expect(opened).not.toHaveBeenCalled()
    sound.unlock()
    expect(opened).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
    expect(await task).toBe(ready === 2)
    expect(sound.stats()).toMatchObject({ preparedRates: [], usedPreparedRate: used })
    expect(channels).toHaveLength(channelCount)
    expect(channels.at(-1)).toHaveLength(Math.ceil(device * 0.49))
    expect(channels.at(-3)).toHaveLength(Math.ceil(device * 3.9))
    sound.dispose()
  },
)

it('falls back when workers are unavailable, blocked or supply an incomplete bank', async () => {
  const { sound, channels, stop, deliver } = harness(48000)
  const pending = sound.prime()
  deliver({ rate: 48000 })
  expect(await pending).toBe(false)
  expect(stop).toHaveBeenCalledOnce()
  vi.stubGlobal('Worker', undefined)
  expect(await sound.prime()).toBe(false)
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw new DOMException('blocked', 'SecurityError')
      }
    },
  )
  expect(await sound.prime()).toBe(false)
  sound.unlock()
  expect(sound.stats().usedPreparedRate).toBe(0)
  expect(channels).toHaveLength(channelCount)
  sound.dispose()
})

it('disposes a partial bank and ignores replies queued before shutdown', async () => {
  const { sound, stop, opened, deliver } = harness(48000)
  const pending = sound.prime()
  const bank = synthesizeBank(48000)
  deliver(bank)
  sound.dispose()
  deliver(bank)
  expect(await pending).toBe(false)
  expect(stop).toHaveBeenCalledOnce()
  expect(opened).not.toHaveBeenCalled()
  expect(sound.stats()).toMatchObject({ preparedRates: [], usedPreparedRate: 0 })
})
