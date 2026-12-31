import { afterEach, expect, it, vi } from 'vitest'
import { bowBodies, resonate } from '../audio/BowBody'
import { resonate as experimentalAttack } from '../../scripts/qa/alternate-bows'
import { SoundEngine, acoustics, brushBlade, cues, layerContact, reflections, synthesize } from '../audio/SoundEngine'
import { acceptsBank, synthesizeBank } from '../audio/Synthesis'
import { ASSASSIN_SPEEDS, BOOST, CELL, FULL_SPEED, MATCH_TIME, MAX_CHARGE, SIZE, SPEEDS, STEP, VISION } from '../config/balance'
import { createActor } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { cell, center } from '../core/maze'
import type { GameEvent, Maze } from '../core/types'

function peak(samples: Float32Array) {
  return samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0)
}

it.each([32000, 44100, 48000])('splices one contact and fades both cut points at %i Hz', (rate) => {
  const track = new Float32Array(rate * 2).fill(-0.6)
  track.fill(0.7, rate)
  const bed = new Float32Array(rate / 4)
  const mixed = layerContact(track, bed, rate, 1, 0.258, 0.84)
  expect(mixed[0]).toBe(0)
  expect(mixed.at(-1)).toBe(0)
  expect(mixed.some((x) => x < 0)).toBe(false)
  expect(peak(mixed)).toBeGreaterThan(0.45)
  expect(peak(bed)).toBe(0)
})

it.each([22050, 44100, 48000, 96000])(
  'synthesizes finite, audible, click-free envelopes at %i Hz',
  (rate) => {
    for (const cue of cues) {
      const pcm = synthesize(cue, rate)
      const max = peak(pcm)
      expect(max, cue).toBeGreaterThan(0.005)
      expect(max, cue).toBeLessThan(1)
      expect(pcm[0]).toBe(0)
      expect(pcm.at(-1)).toBe(0)
    }
  },
)

// Use energy fractions so that gain alone cannot make the two contacts distinct.
// Two 800 Hz low-pass stages measure the body resonance. The late fraction
// excludes the first 32 ms of the hit and includes the shaft sliding away.
function contactProfile(samples: Float32Array, rate: number, speed: number) {
  const scale = rate * speed
  const alpha = 1 - Math.exp((-2 * Math.PI * 800) / scale)
  let first = 0,
    second = 0,
    low = 0,
    late = 0,
    energy = 0
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]
    first += alpha * (sample - first)
    second += alpha * (first - second)
    low += second ** 2
    energy += sample ** 2
    if (i >= 0.032 * scale) late += sample ** 2
  }
  return { body: low / energy, tail: late / energy, energy: energy / scale }
}

it.each([22050, 32000, 44100, 48000, 96000])(
  'separates a glancing shield hit from a crystal pickup at %i Hz',
  (rate) => {
    // Worst-case rate separation: fastest block, slowest crystal. At normal
    // speed and 48 kHz the previous block held 3.7% body and 12.2% tail.
    const block = contactProfile(synthesize('deflect', rate), rate, 1.05)
    const glass = contactProfile(synthesize('splinter', rate), rate, 0.95)
    const plate = contactProfile(synthesize('shield', rate), rate, 1)
    expect(block.body).toBeGreaterThan(10 * glass.body)
    expect(block.tail).toBeGreaterThan(3 * glass.tail)
    expect(block.body).toBeGreaterThan(0.6 * plate.body)
    expect(block.energy).toBeLessThan(0.4 * plate.energy)
  },
)

it.each([22050, 32000, 44100, 48000, 96000])(
  'distinguishes collection, restoration and advancement without masking a hit at %i Hz',
  (rate) => {
    const sample = (cue: Parameters<typeof synthesize>[0]) => contactProfile(synthesize(cue, rate), rate, 1)
    const xp = sample('xp'), heal = sample('heal'), level = sample('level'), leopard = sample('leopard')
    // The healing glass rings longer and lower than an XP chip. Stronger
    // rewards spread over time, unlike the short, immediate hit marker.
    expect(heal.body).toBeGreaterThan(5 * xp.body)
    expect(heal.tail).toBeGreaterThan(0.78)
    expect(leopard.body).toBeGreaterThan(2 * level.body)
    for (const reward of [level, leopard]) {
      expect(reward.energy).toBeGreaterThan(2 * heal.energy)
      expect(reward.tail).toBeGreaterThan(0.9)
    }
    expect(sample('confirm').tail).toBeLessThan(0.08)
  },
)

it.each([22050, 32000, 44100, 48000, 96000])(
  'gives matched-pitch bows different resonances within the original headroom at %i Hz',
  (rate) => {
    const shared = synthesize('shot', rate)
    const original = contactProfile(shared, rate, 1)
    const maximum = peak(shared)
    const variants = bowBodies.map((body) => {
      const signal = new Float32Array(shared.length)
      resonate(shared, rate, body, signal)
      expect(signal[0]).toBe(0)
      expect(Math.abs(signal.at(-1)!)).toBe(0)
      expect(peak(signal)).toBeLessThanOrEqual(maximum + 1e-6)
      const level = contactProfile(signal, rate, 1).energy
      expect(level).toBeGreaterThan(0.5 * original.energy)
      expect(level).toBeLessThanOrEqual(original.energy * 1.00001)
      return signal
    })
    // The previous rate multiplier repeated every four archers. These pairs
    // should still differ at the opposing ends of the random release jitter.
    for (const i of [0, 1, 2]) {
      const heavier = contactProfile(variants[i], rate, 1.05)
      const lighter = contactProfile(variants[i + 4], rate, 0.95)
      expect(heavier.body).toBeGreaterThan(1.3 * lighter.body)
    }
  },
)

it.each([22050, 32000, 44100, 48000, 96000])(
  'audio study: the alternate mix keeps its attack consistent while the limbs ring differently at %i Hz',
  (rate) => {
    const shared = synthesize('shot', rate)
    const contact = Math.round(0.008 * rate)
    const tail = Math.round(0.02 * rate)
    const energy = (pcm: Float32Array) => pcm.reduce((sum, x) => sum + x * x, 0)
    const original = energy(shared.subarray(0, contact))
    const powers: number[] = []
    const bodies = bowBodies.map((profile) => {
      const signal = new Float32Array(shared.length)
      experimentalAttack(shared, rate, profile, signal)
      const attack = signal.subarray(0, contact)
      const power = energy(attack)
      const similarity = attack.reduce((dot, v, i) => dot + v * shared[i], 0) / Math.sqrt(power * original)
      expect(similarity).toBeGreaterThan(0.98)
      expect(power).toBeGreaterThan(0.5 * original)
      powers.push(power)
      return contactProfile(signal.subarray(tail), rate, 1).body
    })
    // Avoid trading away material identity for a louder initial impact.
    expect(10 * Math.log10(Math.max(...powers) / Math.min(...powers))).toBeLessThan(3)
    for (const i of [0, 1, 2]) expect(bodies[i]).toBeGreaterThan(2 * bodies[i + 4])
  },
)

it('keeps early returns centred and decorrelates only the decaying tail', () => {
  const left = new Float32Array(24000),
    right = new Float32Array(left.length)
  reflections(left, 48000, 0)
  reflections(right, 48000, 1)
  expect(peak(left.subarray(0, 600))).toBe(0)
  expect(left[624]).toBeCloseTo(0.36)
  expect(right[624]).toBeCloseTo(0.36)
  expect(left.subarray(0, 2016)).toEqual(right.subarray(0, 2016))
  expect(left.subarray(6200, 6400)).not.toEqual(right.subarray(6200, 6400))
  expect(peak(right.subarray(21000))).toBeLessThan(0.001)
})

it.each([22050, 32000, 44100, 48000, 96000])('keeps wind power and stereo width across the loop seam at %i Hz', (rate) => {
  const [left, right] = synthesizeBank(rate).wind
  const n = left.length
  const window = Math.round(rate * 0.005)
  let power = 0, centre = 0, seam = 0, variation = 0
  for (let i = 0; i < n; i++) {
    const energy = left[i] ** 2 + right[i] ** 2
    power += energy
    centre += (left[i] + right[i]) ** 2 / 2
    if (i < window || i >= n - window) seam += energy
    if (i > 0) variation += (left[i] - left[i - 1]) ** 2 + (right[i] - right[i - 1]) ** 2
  }
  // Preserve a shared low bed without collapsing the canopy to mono.
  expect(centre / power).toBeGreaterThan(0.6)
  expect(centre / power).toBeLessThan(0.78)
  expect(10 * Math.log10(power / (2 * n))).toBeCloseTo(-41.5, 0)
  expect(Math.abs(10 * Math.log10((seam * n) / (power * 2 * window)))).toBeLessThan(3)
  const rmsStep = Math.sqrt(variation / (2 * n))
  for (const channel of [left, right]) expect(Math.abs(channel[0] - channel[n - 1])).toBeLessThan(3 * rmsStep)
})

it('avoids a lateral colour cast on narrow-band sounds at the centre', () => {
  // Convolve the same mono source into both ears at the strongest room
  // return. This catches comb filtering even if both IRs have equal RMS.
  const rate = 16000
  const kernels = [0, 1].map((channel) => {
    const kernel = new Float32Array(Math.ceil(0.49 * rate))
    reflections(kernel, rate, channel)
    return kernel
  })
  for (const cue of ['shield', 'xp', 'fracture'] as const) {
    const dry = synthesize(cue, rate)
    const [left, right] = kernels.map((ir) => {
      const wet = new Float32Array(dry.length + ir.length)
      wet.set(dry)
      for (let i = 0; i < ir.length; i++) {
        const gain = 0.49 * ir[i]
        if (gain) for (let j = 0; j < dry.length; j++) wet[i + j] += dry[j] * gain
      }
      return wet.reduce((n, v) => n + v * v, 0)
    })
    expect(Math.abs(10 * Math.log10(right / left)), cue).toBeLessThan(0.5)
  }
})

it('keeps left and right consistent with yaw, muffles solid walls and drops distant sources', () => {
  const maze: Maze = { walls: new Uint8Array(SIZE * SIZE), open: [], plazas: [] }
  const player = createActor(0, 'listener', center(4 * SIZE + 4), 0)
  const at = { x: player.x + CELL * 2, z: player.z, y: player.height * 0.84 }
  const right = acoustics(maze, player, at)!
  expect(right.x).toBeGreaterThan(0)
  expect(right.delay).toBeCloseTo((CELL * 2) / 343)
  player.yaw = Math.PI
  expect(acoustics(maze, player, at)!.x).toBeLessThan(0)
  player.yaw = Math.PI / 2
  expect(acoustics(maze, player, at)!.z).toBeLessThan(0)
  maze.walls[cell(player) + 1] = 1
  const hidden = acoustics(maze, player, at)!
  expect(hidden.blocked).toBe(true)
  expect(hidden.presence).toBe(0)
  expect(hidden.x).toBe(0)
  player.yaw = 0
  expect(acoustics(maze, player, at)!.x).toBe(0)
  expect(hidden.cutoff).toBeLessThan(right.cutoff / 10)
  expect(hidden.gain).toBeLessThan(right.gain / 4)
  expect(right.presence).toBeGreaterThan(0)
  expect(right.presence).toBeLessThan(1)
  expect(acoustics(maze, player, { ...at, x: player.x + 2 })!.presence).toBe(1)
  expect(acoustics(maze, player, { ...at, x: player.x - 16 })!.presence).toBe(0)
  expect(acoustics(maze, player, { ...at, x: player.x + VISION + 0.01 })).toBeUndefined()
})

it('uses the jumping listener’s ear height and vertical velocity for a passing arrow', () => {
  const maze: Maze = { walls: new Uint8Array(SIZE * SIZE), open: [], plazas: [] }
  const ear = createActor(0, 'listener', center(4 * SIZE + 4), 0)
  ear.y = 1.74
  ear.vy = -4.2
  const passing = { x: ear.x, z: ear.z + 1, y: .84 * ear.height, velocity: { x: 0, y: -1, z: -29 } }
  const sound = acoustics(maze, ear, passing)!
  expect(sound.y).toBeCloseTo(-1.74)
  expect(sound.velocity!.y).toBeCloseTo(3.2)
  expect(sound.delay).toBeCloseTo(Math.hypot(ear.y, 1) / 343, 6)
})

// Minimal scheduling harness. Actual samples and impulse responses are tested above.
// The mock deliberately leaves all sources alive, including one-shots, until stop().
class FakeNode extends EventTarget {
  type = ''
  panningModel = ''
  buffer?: unknown
  gain = { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }
  threshold = this.gain
  ratio = this.gain
  attack = this.gain
  release = this.gain
  frequency = this.gain
  Q = { value: 0 }
  playbackRate = this.gain
  positionX = this.gain
  positionY = this.gain
  positionZ = this.gain
  pan = this.gain
  connect<T>(target: T) {
    return target
  }
  disconnect() {}
  getFloatTimeDomainData() {}
  start = vi.fn()
  stop = vi.fn()
}

class FakeContext {
  currentTime = 0
  sampleRate = 22050
  destination = new FakeNode()
  sources: FakeNode[] = []
  nodes: FakeNode[] = []
  createBuffer(channels: number, length: number) {
    const samples = Array.from({ length: channels }, () => new Float32Array(length))
    return { getChannelData: (c: number) => samples[c] }
  }
  createBufferSource() {
    const node = new FakeNode()
    this.sources.push(node)
    return node
  }
  createGain = () => {
    const node = new FakeNode()
    this.nodes.push(node)
    return node
  }
  createDynamicsCompressor = this.createGain
  createWaveShaper = this.createGain
  createConvolver = this.createGain
  createAnalyser = this.createGain
  createBiquadFilter = this.createGain
  createPanner = this.createGain
  resume = vi.fn(async () => {})
  close = vi.fn(async () => {})
}

afterEach(() => vi.unstubAllGlobals())

function bowScene(context = new FakeContext()) {
  vi.stubGlobal('AudioContext', function () {
    return context
  })
  const engine = new SoundEngine()
  const game = new GameSimulation(18)
  const listener = game.actors[0]
  Object.assign(listener, center(7 * SIZE + 7), { yaw: 0 })
  game.maze.walls.fill(0)
  engine.unlock()
  engine.start(game)
  const fire = (actor: number, dx: number, dz = 0) => {
    const start = context.nodes.length
    engine.play({ type: 'shot', actor, x: listener.x + dx, z: listener.z + dz }, listener)
    const nodes = context.nodes.slice(start)
    const panner = nodes.find((n) => n.panningModel)
    return { level: nodes[0]?.gain, panner }
  }
  return { context, game, listener, engine, fire }
}

it.each([44100, 48000])('keeps milestone energy below incoming threats at %i Hz', (rate) => {
  const energy = (cue: Parameters<typeof synthesize>[0]) =>
    synthesize(cue, rate).reduce((sum, x) => sum + x * x, 0)
  const shot = energy('shot')
  expect(energy('escapement') * 0.77 ** 2).toBeLessThan(shot * 0.02)
  for (const cue of ['clutch', 'chain'] as const) {
    expect(energy(cue) * 0.72 ** 2).toBeLessThan(shot * 0.1)
  }
  expect(energy('narrowWin') * 0.9 ** 2).toBeLessThan(energy('win'))
  // Even the latest edge of the sweep (113 ms plus 26 ms) must leave
  // the two distinguishing attacks clear of the common impact.
  const fall = synthesize('fall', rate)
  const tail = fall.subarray(Math.round(0.041 * rate)).reduce((sum, x) => sum + x * x, 0)
  expect(tail).toBeLessThan(energy('chain') * 0.72 ** 2 * 0.25)
  const victory = synthesize('narrowWin', rate)
  expect(victory.length).toBeGreaterThan(rate)
  expect(peak(victory.subarray(Math.round(rate * 0.55)))).toBeGreaterThan(0.005)
  expect(peak(victory.subarray(Math.round(rate * 1.05)))).toBeLessThan(0.001)
})

it('shortens only the local defeat sound when a streak accent was actually scheduled', () => {
  const { engine, game, context, listener } = bowScene()
  const kill = { type: 'kill', actor: 1, source: 0, x: listener.x + 1.5, z: listener.z } as const
  game.events.push(kill)
  function defeat(source: number) {
    game.tick += 20
    context.currentTime = game.time
    engine.update(game)
    engine.play({ ...kill, source }, listener)
    const pcm = context.sources.at(-1)!.buffer as AudioBuffer
    return pcm.getChannelData(0).length / context.sampleRate
  }
  expect(defeat(0)).toBeGreaterThan(0.7)
  game.history.chain = 2
  expect(defeat(0)).toBeLessThan(0.16)
  expect(defeat(0)).toBeGreaterThan(0.7) // Inside the accent cooldown.
  expect(defeat(2)).toBeGreaterThan(0.7)
  engine.dispose()
})

it('plays one delayed accent per turn, aligning clutch and chain priority with the HUD', () => {
  const { engine, game, listener, context } = bowScene()
  listener.hp = 1
  const kill = { type: 'kill', actor: 1, source: 0, x: listener.x, z: listener.z + 1 } as const
  function update(tick: number, ...events: GameEvent[]) {
    game.tick = tick
    game.events.splice(0, game.events.length, ...events)
    game.history.update(tick, game.actors, game.events)
    context.currentTime = game.time
    const before = context.sources.length
    engine.update(game)
    engine.update(game)
    return context.sources.slice(before)
  }
  const clutch = update(1, kill)
  expect(clutch).toHaveLength(1)
  expect(clutch[0].start.mock.calls[0][0]).toBeCloseTo(game.time + 0.18)
  expect(update(2)).toHaveLength(0)
  const chain = update(31, kill, { ...kill, actor: 2 })
  expect(chain).toHaveLength(1)
  expect(chain[0].buffer).not.toBe(clutch[0].buffer)
  expect(update(32, kill)).toHaveLength(0)
  expect(update(61, kill)[0].buffer).toBe(chain[0].buffer)
  listener.hp = 0
  expect(update(92, { ...kill, actor: 0, source: 3 }, kill)).toHaveLength(0)
  engine.dispose()
})

it('sheds the streak accent in a crowded room while admitting a nearby bow', () => {
  const { engine, game, context, fire } = bowScene()
  for (let i = 0; i < 7; i++) {
    context.currentTime += 0.1
    engine.ui()
  }
  expect(engine.stats().voices).toBe(8)
  game.tick = 50
  game.events.push({ type: 'kill', actor: 1, source: 0, x: 0, z: 0 })
  game.history.chain = 2
  engine.update(game)
  expect(engine.stats().voices).toBe(8)
  expect(fire(2, 2).panner?.panningModel).toBe('HRTF')
  engine.dispose()
})

it('ticks only at warning boundaries and never replays one on resume', () => {
  const { engine, game, context } = bowScene()
  for (const remaining of [31, 30, 29, 10, 9, 4, 3, 2, 1, 0]) {
    game.tick = Math.round((MATCH_TIME - remaining) / STEP)
    context.currentTime = game.time
    engine.start(game)
    const before = context.sources.length
    engine.update(game)
    expect(context.sources.length - before).toBe(Number([30, 10, 3, 2, 1].includes(remaining)))
    engine.start(game)
    const resumed = context.sources.length
    engine.update(game)
    expect(context.sources.length).toBe(resumed)
  }
  engine.dispose()
})

it('substitutes one narrow victory sound only on a close win, even after session teardown', () => {
  const { engine, context } = bowScene()
  const finish = (margin: number) => {
    const game = new GameSimulation(18)
    game.actors[0].xp = game.actors[1].xp + margin
    game.tick = Math.round(MATCH_TIME / STEP)
    engine.start(game)
    engine.update(game)
    engine.stop()
    const before = context.sources.length
    engine.end(margin > 0)
    expect(context.sources.length - before).toBe(1)
    return context.sources.at(-1)!.buffer
  }
  const close = finish(3)
  expect(close).not.toBe(finish(4))
  expect(close).not.toBe(finish(-1))
  engine.dispose()
})

it.each(['impact', 'hurt'])('retains full draw when the first sweep causes %s', (contact) => {
  const { engine, context, game, listener, fire } = bowScene()
  game.orbs.length = game.crystals.length = 0
  if (contact === 'impact') {
    game.actors.length = 1
    game.maze.walls[cell(listener) + SIZE] = 1
    listener.z += CELL / 2 - listener.radius
  } else {
    game.actors.length = 2
    Object.assign(game.actors[1], { x: listener.x, z: listener.z + 1.24 })
  }
  const tap = fire(0, 0).level.value
  const tapPitch = context.sources.at(-1)!.playbackRate.value
  context.currentTime += 1
  listener.charging = true
  listener.charge = MAX_CHARGE
  game.step({ move: { x: 0, z: 0 }, yaw: 0, pitch: 0, draw: false, release: true })
  expect(game.arrows).toHaveLength(0)
  expect(game.events.some((e) => e.type === contact)).toBe(true)
  const release = game.events.find((e) => e.type === 'shot')!
  expect(release.shotSpeed).toBeCloseTo(FULL_SPEED)
  const index = context.nodes.length
  engine.play(release, listener)
  expect(context.nodes[index].gain.value).toBeGreaterThan(1.5 * tap)
  expect(context.sources.at(-1)!.playbackRate.value).toBeLessThan(0.9 * tapPitch)
  engine.dispose()
})

it.each([false, true])('keeps bow identity across sides but hides it in wall spill (foley %s)', async (wet) => {
  const context = new FakeContext()
  if (wet) {
    // Simulate a decoded recording without depending on disk or network.
    const file = context.createBuffer(1, context.sampleRate / 2)
    const string = file.getChannelData(0)
    string[1490] = 0.48
    string[1491] = -0.25
    Object.assign(context, { decodeAudioData: async () => file })
    vi.stubGlobal('fetch', async (path: string) => ({
      ok: path.endsWith('/string.wav'),
      arrayBuffer: async () => new ArrayBuffer(0),
    }))
  }
  const { engine, game, listener, fire } = bowScene(context)
  if (wet) await vi.waitFor(() => expect(engine.stats().foley).toBe(1))
  const release = (actor: number, x: number) => {
    const before = context.sources.length
    context.currentTime += 0.25
    fire(actor, x)
    expect(context.sources.length).toBe(before + 1)
    return context.sources[before].buffer as AudioBuffer
  }
  const base = release(0, 0)
  const pcm = base.getChannelData(0)
  const energy = contactProfile(pcm, context.sampleRate, 1).energy
  const close = game.actors.slice(1).map(({ id }) => release(id, -3))
  expect(new Set(close).size).toBe(7)
  for (const [i, buffer] of close.entries()) {
    const signal = buffer.getChannelData(0)
    expect(signal.length).toBe(pcm.length)
    if (wet) expect(signal[1490]).toBeGreaterThan(0.3)
    expect(peak(signal)).toBeLessThanOrEqual(peak(pcm) + 1e-6)
    expect(contactProfile(signal, context.sampleRate, 1).energy).toBeLessThanOrEqual(energy * 1.00001)
    engine.start(game)
    expect(release(i + 1, 3)).toBe(buffer)
    expect(release(i + 1, 12)).toBe(base)
    game.maze.walls[cell(listener) + 1] = 1
    expect(release(i + 1, 3)).toBe(base)
    game.maze.walls[cell(listener) + 1] = 0
  }
  engine.dispose()
})

it.each([-1, 1])('preserves simultaneous opposing bow attacks, starting on side %i', (side) => {
  const { engine, fire, game, context } = bowScene()
  const first = fire(1, side * 3)
  const solo = first.level.value
  expect(fire(1, -side * 3).panner).toBeUndefined() // Duplicate event from the same archer.
  expect(fire(2, side * 3, 1).panner).toBeUndefined() // Same direction.
  const second = fire(3, -side * 3)
  for (const [index, shot] of [first, second].entries()) {
    expect(shot.panner?.panningModel).toBe('HRTF')
    expect(shot.panner?.positionX.setValueAtTime.mock.calls[0][0]).toBe(side * (index ? -3 : 3))
    expect(shot.level.value).toBeCloseTo(solo * Math.SQRT1_2)
  }
  expect(first.level.value ** 2 + second.level.value ** 2).toBeCloseTo(solo ** 2)
  expect(fire(4, 0, 3).panner).toBeUndefined()
  expect(engine.stats().voices).toBe(3) // Wind and two bows.
  context.currentTime += 0.1
  expect(fire(4, 0, 3).level.value).toBeCloseTo(solo)
  engine.stop()
  engine.start(game)
  expect(fire(4, 0, 3).level.value).toBeCloseTo(solo)
  engine.dispose()
})

it('keeps attenuation and smooths an ongoing attack when a second bearing arrives', () => {
  const { engine, game, listener, context, fire } = bowScene()
  game.maze.walls[cell(listener) + 1] = 1
  const spill = fire(1, 5)
  expect(spill.panner?.panningModel).toBe('equalpower')
  expect(spill.panner?.positionX.setValueAtTime.mock.calls[0][0]).toBe(0)
  const first = fire(2, -2)
  const solo = first.level.value
  context.currentTime += 0.05
  const second = fire(3, 0, 5)
  expect(second.panner?.panningModel).toBe('HRTF')
  const [target, time, smoothing] = first.level.setTargetAtTime.mock.calls[0]
  expect(target).toBeCloseTo(solo * Math.SQRT1_2)
  expect(time).toBe(context.currentTime)
  expect(smoothing).toBeGreaterThan(0)
  expect(second.level.value).toBeLessThan(target)
  expect(second.level.value).toBeGreaterThan(spill.level.value)
  context.currentTime += 0.1
  const fartherSolo = fire(3, 0, 5)
  expect(second.level.value / target).toBeCloseTo(fartherSolo.level.value / solo)
  engine.dispose()
})

it('only direct releases earn transient priority and both ducked buses recover', () => {
  const context = new FakeContext()
  vi.stubGlobal('AudioContext', function () {
    return context
  })
  const engine = new SoundEngine()
  const game = new GameSimulation(93)
  const listener = game.actors[0]
  Object.assign(listener, center(9 * SIZE + 9))
  game.maze.walls.fill(0)
  game.maze.walls[cell(listener) + 1] = 1
  engine.unlock()
  engine.start(game)
  const fire = (actor: number, distance: number) =>
    engine.play({ type: 'shot', actor, x: listener.x + distance, z: listener.z }, listener)
  const shelves = () => context.nodes.filter((n) => n.type === 'highshelf')
  const envelopes = () =>
    context.nodes.map((n) => n.gain.setTargetAtTime.mock.calls).filter((v) => v.length > 1)
  fire(1, 5)
  fire(2, -16)
  expect(shelves()).toHaveLength(0)
  expect(envelopes()).toHaveLength(0)
  fire(3, -3)
  expect(shelves()).toHaveLength(1)
  // The pre-existing distance duck and the two short focus envelopes all
  // return to unity, while preserving nonzero ambient sound throughout.
  expect(envelopes()).toHaveLength(3)
  for (const [attack, release] of envelopes()) {
    expect(attack[0]).toBeGreaterThan(0)
    expect(attack[0]).toBeLessThan(1)
    expect(release[0]).toBe(1)
    expect(release[1] - attack[1]).toBeLessThan(0.15)
  }
  engine.dispose()
})

it('changes contact envelopes independently per emitter and keeps a shield break audible in a burst', () => {
  const context = new FakeContext()
  vi.stubGlobal('AudioContext', function () {
    return context
  })
  const engine = new SoundEngine()
  const game = new GameSimulation(41)
  const player = game.actors[0]
  engine.unlock()
  engine.start(game)
  function play(type: GameEvent['type'], changes: Partial<GameEvent> = {}, gap = 0.15) {
    context.currentTime += gap
    const count = context.sources.length
    engine.play({ type, actor: 0, x: player.x, z: player.z, ...changes }, player)
    expect(context.sources.length).toBe(count + 1)
    return context.sources.at(-1)!.buffer
  }
  const first = play('xp', { value: 1 })
  expect(play('xp', { actor: 1, value: 1 })).toBe(first)
  const second = play('xp', { value: 1 })
  const third = play('xp', { value: 1 })
  const stack = play('xp', { value: 10 })
  expect(new Set([first, second, third, stack]).size).toBe(4)
  expect(play('xp', { value: 1 }, 1.5)).toBe(first)
  const raised = play('power', { power: 'armor' })
  const shield = play('hurt', { value: 1, armorLost: 1 })
  const chip = play('hurt', { value: 1, armorLost: 1 })
  const broken = play('hurt', { value: 2, armorLost: 1, armorBroken: true }, 0)
  expect(new Set([raised, shield, chip, broken]).size).toBe(4)
  engine.stop()
  engine.start(game)
  const stone = play('impact', { y: 1.3 })
  expect(play('impact', { y: 1.3 })).not.toBe(stone)
  expect(play('impact', { y: 0.1 })).not.toBe(stone)
  expect(play('impact', { y: 0 })).not.toBe(stone)
  engine.dispose()
})

it('keeps running contacts below half a tap shot while preserving nearby footsteps and their bearing', () => {
  const { context, game, listener, engine, fire } = bowScene()
  const tap = fire(0, 0).level.value
  const other = game.actors[1]
  Object.assign(other, { x: listener.x + 3, z: listener.z, vz: other.speed })
  listener.vz = listener.speed
  const distanceGain = acoustics(game.maze, listener, { x: other.x, z: other.z, y: 0.09 })!.gain
  for (let i = 0; i < 60; i++) {
    const start = context.nodes.length
    game.tick++
    context.currentTime += STEP
    engine.update(game)
    if (start === context.nodes.length) continue
    const pair = context.nodes.slice(start)
    const [self, remote] = pair
    for (const gain of [self.gain.value, remote.gain.value / distanceGain]) {
      expect(gain).toBeGreaterThan(tap * 0.3)
      expect(gain).toBeLessThan(tap * 0.5)
    }
    const panner = pair.find((node) => node.panningModel === 'HRTF')
    expect(panner?.positionX.setValueAtTime.mock.calls[0][0]).toBe(3)
  }
  expect(engine.stats().steps).toBe(8)
  engine.dispose()
})

it('keeps footfalls on simulation time, rate-limits bursts, and retires wind and tails on every stop', () => {
  const context = new FakeContext()
  vi.stubGlobal('AudioContext', function () {
    return context
  })
  const engine = new SoundEngine()
  const game = new GameSimulation(100)
  const player = game.actors[0]
  engine.unlock()
  engine.start(game)
  expect(engine.stats()).toMatchObject({ voices: 1, active: true })
  engine.draw(true)
  engine.draw(true)
  expect(engine.stats().voices).toBe(2)
  engine.draw(false)
  expect(context.sources[1].stop).toHaveBeenCalled()
  player.vz = player.speed
  for (let i = 0; i < 60; i++) {
    game.tick++
    context.currentTime += STEP
    engine.update(game)
  }
  expect(engine.stats().steps).toBe(4)
  const before = engine.stats().voices
  const event = { type: 'shot', actor: 1, x: player.x + 2, z: player.z } as const
  for (let i = 0; i < 50; i++) engine.play(event, player)
  expect(engine.stats().voices).toBe(before + 1)
  for (let i = 0; i < 50; i++) {
    context.currentTime += 0.15
    engine.play(event, player)
  }
  expect(engine.stats().voices).toBeLessThan(20)
  engine.play({ ...event, actor: 0 }, player)
  expect(engine.stats().voices).toBeLessThanOrEqual(20)
  engine.setVolume(0.47)
  engine.setMuted(true)
  expect(engine.stats()).toMatchObject({ voices: 0, active: false, muted: true, volume: 0.47 })
  expect(context.sources.every((s) => s.stop.mock.calls.length)).toBe(true)
  engine.setMuted(false)
  expect(engine.stats()).toMatchObject({ voices: 1, active: true, volume: 0.47 })
  for (let i = 0; i < 3; i++) {
    engine.stop()
    engine.update(game)
    engine.play(event, player)
    expect(engine.stats().voices).toBe(0)
    engine.start(game)
    expect(engine.stats().voices).toBe(1)
  }
  engine.dispose()
  expect(context.close).toHaveBeenCalledOnce()
})

it('keeps gameplay silent on devices without Web Audio', () => {
  vi.stubGlobal('AudioContext', undefined)
  const engine = new SoundEngine()
  const game = new GameSimulation(11)
  engine.unlock()
  engine.start(game)
  engine.update(game)
  engine.draw(true)
  engine.ui()
  engine.play({ type: 'shot', actor: 0, x: 0, z: 0 }, game.actors[0])
  engine.end(false)
  expect(engine.stats()).toMatchObject({ state: 'off', voices: 0, active: false })
  engine.dispose()
})

it('plays each incoming pass only once, skips player arrows and retains volume across mute', () => {
  const context = new FakeContext()
  vi.stubGlobal('AudioContext', function () {
    return context
  })
  const engine = new SoundEngine()
  const game = new GameSimulation(11)
  const player = game.actors[0]
  engine.unlock()
  engine.start(game)
  game.arrows.push({
    id: 901,
    owner: 0,
    damage: 1,
    age: STEP,
    x: player.x,
    y: 1,
    z: player.z + 1,
    velocity: { x: 0, y: 0, z: -48 },
  })
  engine.update(game)
  expect(engine.stats().voices).toBe(1)
  game.arrows.push({ ...game.arrows[0], id: 902, owner: 1 })
  engine.update(game)
  context.currentTime += 0.5
  engine.update(game)
  expect(engine.stats().voices).toBe(2)
  engine.setVolume(-1)
  expect(engine.stats()).toMatchObject({ volume: 0, active: false, voices: 0 })
  engine.setMuted(true)
  engine.setVolume(1.3)
  engine.setVolume(NaN)
  expect(engine.stats()).toMatchObject({ volume: 1, active: false, voices: 0 })
  engine.setMuted(false)
  expect(engine.stats()).toMatchObject({ volume: 1, active: true, voices: 1 })
  engine.dispose()
})

it('follows relative flight, favours closer passes and cuts off the sweep on impact', () => {
  const { engine, context, game, listener } = bowScene()
  const add = (vx: number, offset: number) => {
    game.arrows.push({
      owner: 1, damage: 1, id: game.tick++, age: STEP,
      x: listener.x - 1, y: listener.height * 0.84, z: listener.z + offset,
      velocity: { x: vx, y: 0, z: 0 },
    })
    const node = context.nodes.length
    engine.update(game)
    return context.nodes.slice(node)
  }
  expect(add(-48, 0)).toHaveLength(0)
  listener.vx = 10
  expect(add(8, 0)).toHaveLength(0) // The runner is faster than the arrow behind them.
  const far = add(48, 1.65)
  const pan = far.find((n) => n.panningModel === 'HRTF')!
  expect(pan.positionX.linearRampToValueAtTime.mock.calls[0][0]).toBeCloseTo(-1 + 0.11 * (48 - 10))
  game.arrows.length = 0
  listener.vx = 0
  context.currentTime += STEP
  engine.update(game)
  engine.update(game)
  expect(far[0].gain.setTargetAtTime).toHaveBeenCalledExactlyOnceWith(0, context.currentTime, 0.006)
  context.currentTime += 0.3
  listener.vx = 10
  const near = add(48, 0.6)
  expect(near[0].gain.value).toBeGreaterThan(2 * far[0].gain.value)
  engine.dispose()
})

it('preserves one material contact and one confirmation over a crowded same-tick skirmish', () => {
  const { engine, context, game, listener } = bowScene()
  game.setPlayerRole('assassin')
  const remote = { type: 'hurt', actor: 1, source: 2, x: listener.x, z: listener.z + 2 } as const
  // This mock doesn't retire any voices, deliberately filling the near bus.
  for (let i = 0; i < 20; i++) {
    context.currentTime += 0.2
    engine.play(remote, listener)
  }
  const count = context.sources.length
  expect(count).toBe(14)
  engine.play({ ...remote, source: 0 }, listener)
  expect(context.sources.length).toBe(count + 2)
  expect(context.sources.at(-1)!.buffer).not.toBe(context.sources[count - 1].buffer)
  engine.play({ ...remote, source: 0, actor: 3 }, listener)
  expect(context.sources.length).toBe(count + 2)
  engine.dispose()
})

it.each([22050, 32000, 44100, 48000, 96000])('decorrelates early melee markers within the original peak budget at %i Hz', (rate) => {
  const { confirm, confirmScrape, confirmNick } = synthesizeBank(rate).mono
  const variants = [confirm, confirmScrape, confirmNick]
  const energy = contactProfile(confirm, rate, 1).energy
  for (const [index, take] of variants.entries()) {
    const profile = contactProfile(take, rate, 1)
    expect(take).toHaveLength(confirm.length)
    expect(peak(take)).toBeLessThanOrEqual(peak(confirm))
    expect(profile.energy / energy).toBeGreaterThan(0.7)
    expect(profile.energy / energy).toBeLessThanOrEqual(1.000001)
    expect(profile.tail).toBeLessThan(0.08)
    for (const prior of variants.slice(0, index)) {
      let aa = 0, ab = 0, bb = 0
      for (let i = 0; i < rate * 0.016; i++) {
        aa += take[i] ** 2
        ab += take[i] * prior[i]
        bb += prior[i] ** 2
      }
      expect(Math.abs(ab / Math.sqrt(aa * bb))).toBeLessThan(0.4)
    }
  }
})

it('changes only rapid blade confirmations, preserving same-sweep coalescing, first strikes and arrows', () => {
  const { game, listener, engine, context } = bowScene()
  game.setPlayerRole('assassin')
  const hit = { type: 'hurt', actor: 1, source: 0, x: listener.x, z: listener.z + 1 } as const
  function marker(after = 0.25) {
    context.currentTime += after
    const before = context.sources.length
    engine.play(hit, listener)
    engine.play({ ...hit, actor: 2 }, listener)
    expect(context.sources).toHaveLength(before + 2)
    const cue = context.sources[before]
    expect(cue.start).toHaveBeenCalledExactlyOnceWith(context.currentTime)
    expect(cue.playbackRate.value).toBe(1)
    return cue.buffer
  }
  const run = Array.from({ length: 6 }, () => marker())
  expect(new Set(run).size).toBe(3)
  for (let i = 1; i < run.length; i++) expect(run[i]).not.toBe(run[i - 1])
  expect(marker(0.6)).toBe(run[0])
  listener.role = 'archer'
  expect(marker()).toBe(run[0])
  expect(marker()).toBe(run[0])
  engine.dispose()
})

it('reserves a separate audible slot for a close bow after distant or occluded shots', () => {
  const context = new FakeContext()
  vi.stubGlobal('AudioContext', function () {
    return context
  })
  const engine = new SoundEngine()
  const game = new GameSimulation(18)
  const player = game.actors[0]
  Object.assign(player, center(7 * SIZE + 7))
  game.maze.walls.fill(0)
  game.maze.walls[cell(player) + 1] = 1
  engine.unlock()
  engine.start(game)
  const fire = (actor: number, dx: number) =>
    engine.play(
      {
        actor,
        type: 'shot',
        x: player.x + dx,
        z: player.z,
      },
      player,
    )
  fire(1, 5)
  fire(2, -2)
  fire(3, -3)
  expect(engine.stats()).toMatchObject({ occluded: 1, voices: 3 })
  // Keep all fake voices alive and saturate the distance budget.
  for (let i = 0; i < 30; i++) {
    context.currentTime += 0.2
    fire(1, 9)
  }
  const before = engine.stats().voices
  fire(2, -2)
  fire(0, 0)
  expect(engine.stats().voices).toBe(before + 2)
  engine.dispose()
})

it('feeds both wall delays from the actual spatializer output and never from its input', () => {
  const context = new FakeContext()
  const spatial = new FakeNode()
  const connections = vi.spyOn(spatial, 'connect')
  const createDelay = vi.fn(() =>
    Object.assign(new FakeNode(), { delayTime: { value: 0 }, channelCount: 2, channelCountMode: 'max' }),
  )
  Object.assign(context, {
    createPanner: () => spatial,
    createDelay,
    createStereoPanner: () => new FakeNode(),
    createBiquadFilter: () => Object.assign(new FakeNode(), { Q: { value: 0 } }),
  })
  const { game, engine, listener, fire } = bowScene(context)
  const tile = cell(listener)
  game.maze.walls[tile - 1] = game.maze.walls[tile + 1] = 1
  fire(1, 0, 3)
  expect(spatial.panningModel).toBe('HRTF')
  expect(createDelay).toHaveBeenCalledTimes(2)
  for (const node of createDelay.mock.results.map(r => r.value)) {
    expect(connections.mock.calls.some(([target]) => target === node)).toBe(true)
    expect(node.channelCountMode).toBe('explicit')
    expect(node.channelCount).toBe(1)
    expect(node.delayTime.value).toBeGreaterThan(0)
  }
  // Changing to the wall-spill or distant bus must not add another tap.
  fire(2, 5)
  fire(3, 0, 12)
  expect(createDelay).toHaveBeenCalledTimes(2)
  engine.dispose()
})

it('includes slash and cleave in the synthesized sample bank and rejects banks missing them', () => {
  expect(cues).toContain('slash')
  expect(cues).toContain('cleave')
  const bank = synthesizeBank(48000)
  expect(acceptsBank(bank, 48000)).toBe(true)
  expect(acceptsBank({ ...bank, mono: { ...bank.mono, slash: new Float32Array(0) } }, 48000)).toBe(false)
  expect(acceptsBank({ ...bank, mono: { ...bank.mono, cleave: new Float32Array(0) } }, 48000)).toBe(false)
  const slash = contactProfile(bank.mono.slash, 48000, 1)
  const cleave = contactProfile(bank.mono.cleave, 48000, 1)
  const hurt = contactProfile(bank.mono.hurt, 48000, 1)
  // Slash is airy/crisp; cleave carries a tighter sharper attack than arrow hurt.
  expect(bank.mono.slash.length / 48000).toBeLessThan(0.25)
  expect(slash.body).toBeLessThan(hurt.body * 0.5)
  expect(cleave.body).toBeLessThan(hurt.body)
})

it.each([44100, 48000])('separates and reuses three recorded blade contacts at %i Hz', async (rate) => {
  const context = new FakeContext()
  context.sampleRate = rate
  const file = context.createBuffer(1, rate / 2)
  const sheet = file.getChannelData(0)
  const mark = Math.round(rate * 0.058)
  sheet[mark] = 0.85
  sheet[Math.round(rate * 0.16) + mark] = -0.85
  sheet[Math.round(rate * 0.32) + mark] = 0.45
  Object.assign(context, { decodeAudioData: async () => file })
  vi.stubGlobal('fetch', async (path: string) => ({
    ok: path.endsWith('/blades.wav'),
    arrayBuffer: async () => new ArrayBuffer(0),
  }))
  const { engine, game, listener } = bowScene(context)
  game.setPlayerRole('assassin')
  await vi.waitFor(() => expect(engine.stats().foley).toBe(1))
  const play = (event: GameEvent) => {
    const before = context.sources.length
    context.currentTime += 0.4
    engine.play(event, listener)
    expect(context.sources.length).toBe(before + (event.type === 'hurt' ? 2 : 1))
    const pcm = (context.sources.at(-1)!.buffer as AudioBuffer).getChannelData(0)
    expect(peak(pcm)).toBeLessThan(1)
    expect(Math.abs(pcm.at(-1)!)).toBe(0)
    return pcm
  }
  const slash = { type: 'slash', actor: 0, x: listener.x, z: listener.z } as const
  const left = play({ ...slash, side: -1 })
  const right = play({ ...slash, side: 1 })
  const bite = play({ type: 'hurt', actor: 1, source: 0, x: listener.x, z: listener.z + 1, value: 2 })
  expect(left[mark]).toBeGreaterThan(0.3)
  expect(right[mark]).toBeLessThan(-0.25)
  expect(bite[mark]).toBeGreaterThan(0.5)
  engine.start(game)
  expect(play({ ...slash, side: -1 })).toBe(left)
  expect(play({ ...slash, side: 1 })).toBe(right)
  engine.dispose()
})

it('routes slash events through spatial acoustics, occlusion, wall reflections, cooldowns and claw pitch', () => {
  const context = new FakeContext()
  const createDelay = vi.fn(() =>
    Object.assign(new FakeNode(), { delayTime: { value: 0 }, channelCount: 2, channelCountMode: 'max' }),
  )
  Object.assign(context, {
    createDelay,
    createStereoPanner: () => new FakeNode(),
    createBiquadFilter: () => Object.assign(new FakeNode(), { Q: { value: 0 } }),
  })
  const { game, engine, listener } = bowScene(context)
  game.setPlayerRole('assassin')
  const tile = cell(listener)
  game.maze.walls[tile - 1] = game.maze.walls[tile + 1] = 1

  const playSlash = (actor: number, dx: number, dz = 0, side: -1 | 1 = 1) => {
    const startSource = context.sources.length
    const startNode = context.nodes.length
    engine.play({ type: 'slash', actor, x: listener.x + dx, z: listener.z + dz, yaw: 0, side }, listener)
    const source = context.sources[startSource]
    const nodes = context.nodes.slice(startNode)
    const panner = nodes.find((n) => n.panningModel)
    return { source, level: nodes[0]?.gain, panner }
  }

  // Local slash plays, alternates side pitch, reflects off adjacent stone walls and respects cooldown.
  const left = playSlash(0, 0, 0, -1)
  expect(left.source).toBeDefined()
  expect(left.panner).toBeUndefined()
  expect(createDelay).toHaveBeenCalledTimes(2)
  const beforeSpam = context.sources.length
  for (let i = 0; i < 10; i++) playSlash(0, 0, 0, 1)
  expect(context.sources.length).toBe(beforeSpam)

  context.currentTime += 0.4
  const right = playSlash(0, 0, 0, 1)
  expect(right.source.buffer).toBe(left.source.buffer)
  expect(right.source.playbackRate.value).toBeGreaterThan(left.source.playbackRate.value * 0.99)

  // Claw buffs volume slightly and lowers pitch for heavier blade feel.
  listener.claw = true
  context.currentTime += 0.4
  const clawed = playSlash(0, 0, 0, 1)
  expect(clawed.level.value).toBeGreaterThan(right.level.value)
  expect(clawed.source.playbackRate.value).toBeLessThan(right.source.playbackRate.value * 1.05)

  // Nearby unoccluded remote slash uses HRTF panning and reflects off the room walls.
  const delaysBeforeNear = createDelay.mock.calls.length
  const near = playSlash(1, 0, 3, 1)
  expect(near.panner?.panningModel).toBe('HRTF')
  expect(createDelay.mock.calls.length).toBe(delaysBeforeNear + 2)

  // Wall-occluded remote slash muffles through equalpower, centers bearing, and skips reflections.
  const delaysBeforeBlocked = createDelay.mock.calls.length
  const blocked = playSlash(2, 5, 0, 1)
  expect(blocked.panner?.panningModel).toBe('equalpower')
  expect(blocked.panner?.positionX.setValueAtTime.mock.calls[0][0]).toBe(0)
  expect(blocked.level.value).toBeLessThan(near.level.value * 0.4)
  expect(createDelay.mock.calls.length).toBe(delaysBeforeBlocked)
  engine.dispose()
})

it.each([22050, 44100, 48000, 96000])('varies empty strokes without a brighter or louder transient at %i Hz', (rate) => {
  const dry = synthesize('slash', rate)
  const takes = [dry, brushBlade(dry, rate, false), brushBlade(dry, rate, true)]
  const profiles = takes.map((take) => contactProfile(take, rate, 1))
  for (const [index, take] of takes.entries()) {
    expect(take).toHaveLength(dry.length)
    expect(peak(take)).toBeLessThanOrEqual(peak(dry))
    expect(take[0]).toBe(0)
    expect(Math.abs(take.at(-1)!)).toBe(0)
    expect(profiles[index].energy).toBeGreaterThan(profiles[0].energy * 0.32)
    if (!index) continue
    expect(profiles[index].energy).toBeLessThan(profiles[index - 1].energy)
    expect(profiles[index].body).toBeGreaterThan(profiles[index - 1].body)
  }
})

it('rotates each hand during sustained empty cuts and restores its attack after contact or a rest', () => {
  const { context, game, listener, engine } = bowScene()
  game.setPlayerRole('assassin')
  function swing(side: 1 | -1, wait = 0.25) {
    context.currentTime += wait
    const before = context.sources.length
    engine.play({ type: 'slash', actor: 0, x: listener.x, z: listener.z, side }, listener)
    expect(context.sources).toHaveLength(before + 1)
    const source = context.sources.at(-1)!
    expect(source.start).toHaveBeenCalledExactlyOnceWith(context.currentTime)
    return source.buffer
  }
  const sequence = Array.from({ length: 12 }, (_, i) => swing(i % 2 ? -1 : 1))
  expect(new Set(sequence).size).toBe(5)
  for (let i = 2; i < sequence.length; i++) expect(sequence[i]).not.toBe(sequence[i - 2])
  game.events.push({ type: 'hurt', actor: 1, source: 0, x: listener.x, z: listener.z + 1 })
  expect(swing(1)).toBe(sequence[0])
  game.events.length = 0
  expect(swing(-1)).toBe(sequence[0])
  expect(swing(1)).not.toBe(sequence[0])
  expect(swing(-1, 0.5)).toBe(sequence[0])
  engine.dispose()
})

it('uses cleave accent for unarmored assassin melee hits while preserving arrow hurt and armor break cues', () => {
  const { context, game, listener, engine } = bowScene()
  game.setPlayerRole('assassin')
  const triggerHurt = (source: number, changes: Partial<GameEvent> = {}) => {
    context.currentTime += 0.25
    const before = context.sources.length
    engine.play(
      { type: 'hurt', actor: 1, source, value: 2, x: listener.x + 2, z: listener.z, ...changes },
      listener,
    )
    expect(context.sources.length).toBe(before + (source === 0 ? 2 : 1))
    return context.sources.at(-1)?.buffer
  }
  const arrowHit = triggerHurt(2, { value: 1 })
  const meleeHit = triggerHurt(0, { value: 2 })
  const armorHit = triggerHurt(0, { value: 2, armorLost: 2 })
  const armorBreak = triggerHurt(0, { value: 2, armorLost: 1, armorBroken: true })
  expect(meleeHit).toBeDefined()
  expect(meleeHit).not.toBe(arrowHit)
  expect(armorHit).not.toBe(meleeHit)
  expect(armorBreak).not.toBe(meleeHit)
  expect(armorBreak).not.toBe(armorHit)
  engine.dispose()
})

it('distinguishes the speed of a visible stone hit without identifying a blocked shot', () => {
  function impact(speed: number, blocked: boolean) {
    const { engine, context, game, listener } = bowScene()
    if (blocked) game.maze.walls[cell(listener) + 1] = 1
    const before = context.nodes.length
    engine.play({
      type: 'impact', actor: 1, x: listener.x + 5, y: 1.3, z: listener.z,
      incoming: { x: speed, y: 0, z: 0 },
    }, listener)
    const result = { level: context.nodes[before].gain.value, pitch: context.sources.at(-1)!.playbackRate.value }
    engine.dispose()
    return result
  }
  const tap = impact(8, false), full = impact(48, false)
  expect(full.level).toBeGreaterThan(1.3 * tap.level)
  expect(full.pitch).toBeLessThan(0.9 * tap.pitch)
  expect(impact(8, true)).toEqual(impact(48, true))
})

it.each([1, -1] as const)('aligns side %i blade contact, surface position and lethal follow-through', (side) => {
  const { engine, context, game, listener } = bowScene()
  game.setPlayerRole('assassin')
  const { x, z } = listener
  const slash: GameEvent = { type: 'slash', actor: 0, x, z, yaw: 0, side }
  const hit = { x: x + 1.7, y: 1.1, z: z + 1.7 }
  const victim = { actor: 1, source: 0, x: x + 2, z: z + 2, value: 2 }
  game.events.push(slash, { type: 'hurt', ...victim, hit, lethal: true }, { type: 'kill', ...victim })
  const before = context.sources.length
  for (const e of game.events) engine.play(e, listener)
  const [swing, marker, contact, death] = context.sources.slice(before)
  const delay = side === 1 ? 0.025 : 0.113
  expect(swing.start).toHaveBeenCalledExactlyOnceWith(0)
  expect(marker.start).toHaveBeenCalledExactlyOnceWith(0)
  expect(contact.start.mock.calls[0][0]).toBeCloseTo(delay + acoustics(game.maze, listener, hit)!.delay, 6)
  expect(death.start.mock.calls[0][0]).toBeCloseTo(delay + 0.026 + acoustics(game.maze, listener, victim)!.delay, 6)
  engine.dispose()
})

it('uses the first blade crossing for a single cleave even when the later victim has a lower id', () => {
  const { engine, context, game, listener } = bowScene()
  game.setPlayerRole('assassin')
  const { x, z } = listener
  const first = { type: 'hurt', actor: 2, source: 0, x: x + 2, z: z + 2, value: 2 } as const
  game.events.push({ type: 'slash', actor: 0, x, z, yaw: 0, side: 1 }, { ...first, actor: 1, x: x - 2 }, first)
  const before = context.sources.length
  for (const e of game.events) engine.play(e, listener)
  const played = context.sources.slice(before)
  expect(played).toHaveLength(3)
  expect(played[1].start).toHaveBeenCalledExactlyOnceWith(0)
  expect(played[2].start.mock.calls[0][0]).toBeCloseTo(0.025 + acoustics(game.maze, listener, first)!.delay, 6)
  engine.dispose()
})

it('keeps the input and bow on time while alternating strikes and blade rebounds per attacker', () => {
  const { engine, game, context, listener, fire } = bowScene()
  game.setPlayerRole('assassin')
  const hit = { type: 'hurt' as const, actor: 1, source: 0, x: listener.x, z: listener.z + 2, value: 2 }
  const distanceDelay = acoustics(game.maze, listener, hit)!.delay
  const strike = (side: -1 | 1, armorLost = 0, armorBroken = false) => {
    const before = context.sources.length
    engine.play({ type: 'slash', actor: 0, x: listener.x, z: listener.z, side }, listener)
    engine.play({ ...hit, armorLost, armorBroken }, listener)
    const played = context.sources.slice(before)
    expect(played).toHaveLength(3)
    const [swing, confirm, contact] = played
    expect(swing.start).toHaveBeenCalledExactlyOnceWith(context.currentTime)
    expect(confirm.start).toHaveBeenCalledExactlyOnceWith(context.currentTime)
    const lag = contact.start.mock.calls[0][0] - context.currentTime - distanceDelay
    expect(lag).toBeGreaterThan(0.04)
    expect(lag).toBeLessThan(0.06)
    return contact.buffer
  }
  const first = strike(1)
  context.currentTime += 0.2
  // A simultaneous arrow from a third party does not advance the blade sequence.
  engine.play({ ...hit, source: 3 }, listener)
  const shot = context.sources.at(-1)!
  expect(shot.start.mock.calls[0][0]).toBeCloseTo(context.currentTime + distanceDelay)
  context.currentTime += 0.2
  const second = strike(-1)
  context.currentTime += 0.4
  expect(strike(1)).toBe(first)
  context.currentTime += 0.4
  const plate = strike(-1, 2)
  context.currentTime += 0.4
  const crack = strike(1, 1, true)
  expect(new Set([first, second, plate, crack, shot.buffer]).size).toBe(5)
  context.currentTime += 1
  engine.start(game)
  game.actors[0].role = 'archer'
  fire(0, 0)
  expect(context.sources.at(-1)!.start).toHaveBeenCalledExactlyOnceWith(context.currentTime)
  engine.dispose()
})

it.each([44100, 48000])('uses a lighter, brighter follow-through with a distinct late edge at %i Hz', (rate) => {
  const bite = contactProfile(synthesize('cleave', rate), rate, 1)
  const drag = contactProfile(synthesize('backcut', rate), rate, 1)
  const plate = contactProfile(synthesize('parry', rate), rate, 1)
  expect(drag.energy).toBeLessThan(bite.energy * 0.9)
  expect(drag.energy).toBeGreaterThan(bite.energy * 0.35)
  expect(drag.tail).toBeGreaterThan(bite.tail * 1.4)
  expect(plate.body).toBeLessThan(drag.body * 0.7)
})

it('scales footstep cadence against SPEEDS[0] with clamped gain so leveling and buffed assassins step faster', () => {
  const runSeconds = (role: 'archer' | 'assassin', vx: number, seconds = 1) => {
    const context = new FakeContext()
    vi.stubGlobal('AudioContext', function () {
      return context
    })
    const engine = new SoundEngine()
    const game = new GameSimulation(100, false, role)
    const player = game.actors[0]
    engine.unlock()
    engine.start(game)
    player.vx = vx
    const gains: number[] = []
    const ticks = Math.round(seconds / STEP)
    for (let i = 0; i < ticks; i++) {
      const nodeStart = context.nodes.length
      game.tick++
      context.currentTime += STEP
      engine.update(game)
      if (context.nodes.length > nodeStart) gains.push(context.nodes[nodeStart].gain.value)
    }
    const steps = engine.stats().steps
    engine.dispose()
    return { steps, maxGain: Math.max(...gains) }
  }

  const archer = runSeconds('archer', SPEEDS[0], 1)
  const sinLv1 = runSeconds('assassin', ASSASSIN_SPEEDS[0], 1)
  const sinLv6 = runSeconds('assassin', ASSASSIN_SPEEDS[5], 1)
  const sinBuff = runSeconds('assassin', ASSASSIN_SPEEDS[5] * BOOST, 1)
  const sinClamp = runSeconds('assassin', 25, 1)

  expect(archer.steps).toBe(4)
  expect(sinLv1.steps).toBeGreaterThan(archer.steps)
  expect(sinLv6.steps).toBeGreaterThanOrEqual(sinLv1.steps)
  expect(sinBuff.steps).toBeGreaterThan(sinLv6.steps)
  // Extreme speeds stay clamped to 2.0x cadence and bounded contact gain.
  expect(sinClamp.steps).toBe(sinBuff.steps)
  expect(sinBuff.maxGain).toBeLessThanOrEqual(0.92 * 0.32 * 1.08 + 1e-6)
  expect(sinClamp.maxGain).toBeLessThanOrEqual(0.92 * 0.32 * 1.08 + 1e-6)
})

it.each([44100, 48000])('keeps empty-cut timing but moves the sleeve energy later at %i Hz', rate => {
  const dry = synthesize('slash', rate)
  const centroid = (pcm: Float32Array) => {
    let energy = 0, moment = 0
    for (let i = 0; i < pcm.length; i++) {
      energy += pcm[i] ** 2
      moment += pcm[i] ** 2 * i
    }
    return moment / energy / rate
  }
  for (const soft of [true, false]) {
    const first = brushBlade(dry, rate, soft)
    const late = brushBlade(dry, rate, soft, true)
    expect(centroid(late) - centroid(first)).toBeGreaterThan(.005)
    expect(peak(late)).toBeLessThanOrEqual(peak(dry))
    expect(late.length).toBe(dry.length)
    expect(late.at(-1)).toBeCloseTo(0)
  }
})
