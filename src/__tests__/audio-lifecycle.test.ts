import { afterEach, expect, it, vi } from 'vitest'
import { SoundEngine } from '../audio/SoundEngine'
import { airborne, jumpSpeed, stepCooldown, stepTicks, strideAt } from '../core/Footing'
import { Footwork } from '../scene/Footwork'
import { GameSimulation } from '../core/GameSimulation'
import { cell, center } from '../core/maze'
import { ASSASSIN_SPEEDS, BOOST, SIZE, STEP } from '../config/balance'

// Count explicit edges in the game graph, independently of a browser's
// optimisation or garbage collection of silent native nodes.
const param = () => ({
  value: 1,
  sets: [] as [number, number][],
  ramps: [] as [number, number][],
  targets: [] as [number, number, number][],
  setValueAtTime(value: number, time: number) {
    this.sets.push([value, time])
  },
  linearRampToValueAtTime(value: number, time: number) {
    this.ramps.push([value, time])
  },
  setTargetAtTime(value: number, time: number, tau: number) {
    this.targets.push([value, time, tau])
  },
})

class Link extends EventTarget {
  readonly inputs = new Set<Link>()
  readonly outputs = new Set<Link>()
  readonly gain = param()
  readonly frequency = param()
  readonly Q = param()
  readonly positionX = param()
  readonly positionY = param()
  readonly positionZ = param()
  readonly playbackRate = param()
  readonly threshold = param()
  readonly attack = param()
  readonly release = param()
  readonly ratio = param()
  readonly delayTime = param()
  readonly pan = param()
  buffer?: unknown
  onended?: () => void
  stops?: number
  loop = false
  constructor(readonly kind: string) {
    super()
  }
  connect(other: Link) {
    this.outputs.add(other)
    other.inputs.add(this)
    return other
  }
  disconnect() {
    for (const other of this.outputs) other.inputs.delete(this)
    this.outputs.clear()
  }
  start() {}
  stop(at: number) {
    this.stops = at
  }
  getFloatTimeDomainData() {}
  end() {
    this.onended?.()
    this.dispatchEvent(new Event('ended'))
  }
}

function setup() {
  const timers = new Set<() => void>()
  vi.stubGlobal('setInterval', (f: () => void) => {
    timers.add(f)
    return f
  })
  vi.stubGlobal('clearInterval', (f: () => void) => timers.delete(f))
  const sources: Link[] = []
  const clock = {
    currentTime: 0,
    sampleRate: 22050,
    state: 'running',
    destination: new Link('destination'),
    createBuffer(n: number, length: number) {
      const data = Array.from({ length: n }, () => new Float32Array(length))
      return { getChannelData: (channel: number) => data[channel] }
    },
    createBufferSource() {
      const node = new Link('source')
      sources.push(node)
      return node
    },
    createGain: () => new Link('gain'),
    createDynamicsCompressor: () => new Link('compressor'),
    createWaveShaper: () => new Link('shaper'),
    createAnalyser: () => new Link('meter'),
    createBiquadFilter: () => new Link('filter'),
    createPanner: () => new Link('panner'),
    createStereoPanner: () => new Link('pan'),
    createDelay: () => new Link('delay'),
    createConvolver: () => new Link('echoes'),
    async resume() {},
    async close() {
      this.state = 'closed'
    },
  }
  vi.stubGlobal('AudioContext', function () {
    return clock
  })
  const sound = new SoundEngine()
  const game = new GameSimulation(7)
  const ear = Object.assign(game.actors[0], center(9 * SIZE + 9), { yaw: 0 })
  game.maze.walls.fill(0)
  game.maze.walls[cell(ear) - 1] = game.maze.walls[cell(ear) + 1] = 1
  sound.unlock()
  sound.start(game)
  const fire = (actor: number, x = 0) => {
    const before = sources.length
    sound.play({ type: 'shot', actor, x: ear.x + x, z: ear.z + (actor && !x ? 3 : 0) }, ear)
    return sources[before]
  }
  function connected() {
    const seen = new Set<Link>()
    function visit(link: Link) {
      if (seen.has(link)) return
      seen.add(link)
      for (const parent of link.inputs) visit(parent)
    }
    visit(clock.destination)
    return [...seen]
  }
  const count = (kind: string) => connected().filter((node) => node.kind === kind).length
  const sweep = () => timers.forEach((f) => f())
  return { clock, sound, game, ear, fire, sources, timers, sweep, connected, count }
}

afterEach(() => vi.unstubAllGlobals())

it.each([0, 7.2])('silences airborne running and sounds the loaded boot once at %s m/s', speed => {
  const { sound, game, ear, clock, sources } = setup()
  const walk = new Footwork(ear, game.maze)
  ear.vz = speed
  ear.vy = jumpSpeed
  for (let i = 0; i < 51; i++) {
    const before = sources.length
    game.tick++
    clock.currentTime += STEP
    ear.z += speed * STEP
    airborne(ear)
    sound.update(game)
    walk.update(1, 0)
    for (const b of walk.boots)
      if (b.landed && !b.paired) sound.landing(ear, b.ankle, .85, b.pivoted, b.impact, b.side > 0)
    if (ear.y > 0) expect(sound.stats().steps).toBe(0)
    else {
      expect(sound.stats().steps).toBe(1)
      // Heel and body still work without decoded water or wool recordings.
      expect(sources.length - before).toBeGreaterThanOrEqual(2)
    }
  }
  expect(ear.y).toBe(0)
  sound.dispose()
})

it('keeps an existing sound at its original elevation when the listener jumps', () => {
  const { sound, game, ear, clock, fire, connected } = setup()
  fire(1)
  const position = connected().find(n => n.kind === 'panner')!
  const start = position.positionY.sets[0][0]
  clock.currentTime = .05
  ear.y = 1.75
  sound.update(game)
  expect(position.positionY.ramps.at(-1)![0]).toBeCloseTo(start - ear.y)
  clock.currentTime += .05
  ear.y = 0
  sound.update(game)
  expect(position.positionY.ramps.at(-1)![0]).toBeCloseTo(start)
  sound.dispose()
})

it.each([false, true])('stops the rush on the actual braking frame and respects the ground (airborne %s)', air => {
  const { sound, game, ear, clock, sources, connected } = setup()
  const stop = 5
  ear.y = air ? 1.2 : 0
  ear.vx = strideAt(0) / STEP
  ear.stepCooldown = stepCooldown
  sound.play({ type: 'evade', actor: 0, yaw: Math.PI / 2, x: ear.x, y: ear.y, z: ear.z }, ear)
  const pan = connected().find(p => p.kind === 'pan' && p.pan.ramps.length === 2)!
  expect(pan.pan.sets[0][0]).toBeGreaterThan(0)
  expect(pan.pan.ramps[0][0]).toBeLessThan(0)
  expect(pan.pan.ramps[1][0]).toBe(0)
  const gain = [...pan.inputs][0].gain
  for (let tick = 1; tick <= stop; tick++) {
    game.tick++
    ear.stepCooldown = stepCooldown - tick * STEP
    ear.vx = tick < stop ? strideAt(tick) / STEP : 0
    clock.currentTime += STEP
    const before = sources.length
    sound.update(game)
    if (tick === stop) {
      expect(sources.length - before).toBe(air ? 0 : 2)
      expect(gain.targets.at(-1)).toEqual([0, clock.currentTime, .009])
    } else expect(gain.targets).toHaveLength(0)
  }
  const count = sources.length
  for (let tick = stop + 1; tick <= stepTicks; tick++) {
    game.tick++
    ear.stepCooldown = stepCooldown - tick * STEP
    clock.currentTime += STEP
    sound.update(game)
  }
  expect(sources).toHaveLength(count)
  expect(sound.stats().steps).toBe(0)
  sound.dispose()
})

it('smooths sheltered wind independently of the dry path without rebuilding the room', () => {
  const { clock, sound, game, connected, count } = setup()
  const wind = connected().find((node) => node.loop)!
  const level = [...wind.outputs][0]
  const shelter = [...level.outputs][0]
  expect(shelter.kind).toBe('filter')
  const room = connected().find((node) => node.kind === 'echoes')!
  const send = [...room.outputs][0]
  const covered = shelter.frequency.value, wet = send.gain.value
  const idle = connected().length
  game.maze.walls.fill(0)
  game.tick = 12
  clock.currentTime = 0.2
  sound.update(game)
  const [cutoff, at, fade] = shelter.frequency.targets[0]
  expect(cutoff).toBeGreaterThan(4 * covered)
  expect(at).toBe(clock.currentTime)
  expect(fade).toBeGreaterThan(0.1)
  expect(send.gain.targets[0][0]).toBeLessThan(wet / 2)
  expect(connected().length).toBe(idle)
  expect(count('source')).toBe(1)
  expect(count('echoes')).toBe(1)
  sound.dispose()
  expect(shelter.outputs.size).toBe(0)
})

it('alternates two reusable dry boot routes at sprint speed without repeating a contact', () => {
  const { clock, sound, game, ear, sources, connected, sweep } = setup()
  game.setPlayerRole('assassin')
  ear.vz = ASSASSIN_SPEEDS[5] * BOOST
  const boots = new Set<Link>()
  const textures = new Set<unknown>()
  let previous: unknown
  let contacts = 0
  // Stop before the first ambient leaves arrive at 1.8 seconds.
  for (let i = 0; i < 100; i++) {
    const before = sources.length
    game.tick++
    clock.currentTime += STEP
    sound.update(game)
    if (sources.length === before) continue
    const sole = sources[before]
    const level = [...sole.outputs][0]
    const pan = [...level.outputs].find((edge) => edge.kind === 'pan')!
    expect(Math.sign(pan.pan.value)).toBe(contacts % 2 === 0 ? 1 : -1)
    expect(Math.abs(pan.pan.value)).toBeLessThan(0.2)
    expect(sole.buffer).not.toBe(previous)
    previous = sole.buffer
    textures.add(sole.buffer)
    boots.add(pan)
    contacts++
    sole.end()
  }
  expect(contacts).toBe(10)
  expect(boots.size).toBe(2)
  expect(textures.size).toBe(4)
  clock.currentTime += 1
  sweep()
  expect(connected().filter((n) => n.kind === 'pan')).toHaveLength(2)
  sound.dispose()
  expect([...boots].every((pan) => pan.outputs.size === 0)).toBe(true)
})

it('mirrors the local blades across the cut, leaves space for contact and retires the stereo path', () => {
  const { clock, sound, game, ear, sources, connected, sweep, timers } = setup()
  game.setPlayerRole('assassin')
  const baseline = connected().length
  let missPower = 0
  for (const hand of [-1, 1] as const) {
    const onset = clock.currentTime
    if (hand === 1) game.events.push({ type: 'hurt', actor: 1, source: 0, x: ear.x, z: ear.z + 2 })
    const before = sources.length
    sound.play({ type: 'slash', actor: 0, x: ear.x, z: ear.z, side: hand }, ear)
    expect(sources.length).toBe(before + 1)
    const blade = sources[before]
    const level = [...blade.outputs][0]
    const path = [...level.outputs][0]
    expect(path.kind).toBe('pan')
    expect(path.pan.sets[0][0] * hand).toBeGreaterThan(0)
    const [startPan, start] = path.pan.sets.at(-1)!
    const [endPan, end] = path.pan.ramps[0]
    expect(startPan).toBeCloseTo(-endPan)
    expect((start + end) / 2 - onset).toBeCloseTo(0.069, 3)
    expect(path.pan.ramps.at(-1)![0]).toBe(0)
    const power = level.gain.value ** 2
    if (hand === -1) missPower = power
    else expect(power).toBeLessThan(0.5 * missPower)
    blade.end()
    clock.currentTime += 1
    sweep()
    expect(connected().length).toBe(baseline)
    expect(timers.size).toBe(0)
  }
  sound.dispose()
})

it('pans incoming damage from the actual contact even when the shooter moves to the opposite side', () => {
  const { clock, sound, game, ear, sources } = setup()
  game.actors[1].x = ear.x - 1.5
  const hit = { x: ear.x + ear.radius, y: 1, z: ear.z }
  for (const yaw of [0, Math.PI]) {
    ear.yaw = yaw
    clock.currentTime += 1
    sound.play({ type: 'hurt', actor: 0, x: ear.x, z: ear.z, hit, source: 1 }, ear)
    const level = [...sources.at(-1)!.outputs][0]
    const path = [...level.outputs][0]
    expect(path.kind).toBe('pan')
    expect(Math.sign(path.pan.sets[0][0])).toBe(yaw ? -1 : 1)
    expect(path.pan.ramps.at(-1)![0]).toBe(0)
  }
  sound.dispose()
})

it('keeps one direct path and one convolution per bounce, without feedback or duplicate dry sends', () => {
  const { sound, fire, clock } = setup()
  for (const actor of [0, 1]) {
    const paths: string[][] = []
    function visit(node: Link, seen: Link[]) {
      if (seen.includes(node)) throw Error('Acoustic feedback loop')
      if (node === clock.destination) paths.push(seen.map((n) => n.kind))
      for (const next of node.outputs) visit(next, [...seen, node])
    }
    visit(fire(actor), [])
    for (const dry of [true, false]) {
      const matched = paths.filter((path) => path.includes('echoes') !== dry)
      expect(matched.filter((path) => !path.includes('delay'))).toHaveLength(1)
      expect(matched.filter((path) => path.includes('delay'))).toHaveLength(2)
    }
  }
  sound.dispose()
})

it('drains one hundred ended voices using the audio clock, even with no simulation updates', () => {
  const { clock, sound, fire, timers, sweep, connected, count } = setup()
  const idle = connected().length
  for (let i = 0; i < 100; i++) {
    clock.currentTime += 1
    fire(i % 2).end()
    expect(timers.size).toBe(1)
    expect(count('delay')).toBe(2)
    expect(count('panner')).toBe(i % 2)
  }
  // Even if many wall-clock polls occur, a frozen device must keep the tail.
  for (let i = 0; i < 40; i++) sweep()
  clock.currentTime += 0.58
  sweep()
  expect(count('delay')).toBe(2)
  clock.currentTime += 0.25
  sweep()
  expect(timers.size).toBe(0)
  expect(connected().length).toBe(idle)
  expect(count('echoes')).toBe(1)
  expect(count('source')).toBe(1)
  sound.dispose()
})

it('lets overlapping tails share one sweep and does not reclaim the next active voice', () => {
  const { clock, sound, fire, timers, sweep, count } = setup()
  const a = fire(0),
    b = fire(1)
  a.end()
  b.end()
  expect(timers.size).toBe(1)
  clock.currentTime += 0.5
  const c = fire(1)
  expect(count('delay')).toBe(6)
  clock.currentTime += 0.3
  sweep()
  expect(count('delay')).toBe(2)
  expect(count('panner')).toBe(1)
  expect(timers.size).toBe(0)
  c.end()
  clock.state = 'closed'
  sweep()
  expect(count('delay')).toBe(0)
  expect(timers.size).toBe(0)
  sound.dispose()
})

it('separates late callbacks across pause, rematch and mute, including device shutdown without ended', () => {
  const { clock, sound, game, fire, timers, sources, connected, count } = setup()
  const idle = connected().length
  for (const mode of ['pause', 'rematch', 'mute']) {
    const air = sources.at(-1)!
    expect(air.loop).toBe(true)
    fire(1).end()
    sound.draw(true)
    const draw = sources.at(-1)!
    if (mode === 'mute') {
      sound.setMuted(true)
      sound.setMuted(false)
    } else {
      sound.stop()
      sound.start(mode === 'pause' ? game : new GameSimulation(78))
    }
    expect(timers.size).toBe(0)
    expect(air.stops).toBeCloseTo(clock.currentTime + 0.025)
    expect(count('echoes')).toBe(2)
    clock.currentTime += 0.025
    // The old room finishes after a new one is already audible.
    air.end()
    draw.end()
    expect(connected().length).toBe(idle)
    expect(count('echoes')).toBe(1)
    expect(sound.stats().voices).toBe(1)
  }
  sound.dispose()
  expect(count('echoes')).toBe(0)
  expect(count('source')).toBe(0)
  expect(timers.size).toBe(0)
})

it.each([Math.PI / 2, Math.PI, -Math.PI / 2])(
  'keeps distinct world bearings audible across a %f radian turn within one volley',
  (yaw) => {
    const { sound, clock, fire, ear, count } = setup()
    const first = fire(1, -1.9)
    ear.yaw = yaw
    clock.currentTime += 0.08
    expect(fire(2, -1.9)).toBeUndefined()
    expect(fire(2, 1.9)).toBeDefined()
    expect(count('panner')).toBe(2)
    expect(first.outputs.size).toBe(1)
    expect(fire(3)).toBeUndefined()
    sound.dispose()
  },
)

it('moves an existing dry source and both wall images around the listener along the shorter arc', () => {
  const { clock, sound, game, ear, fire, connected } = setup()
  const source = fire(1, -1.9)
  const level = [...source.outputs][0]
  const position = connected().find((n) => n.kind === 'panner')!
  const taps = connected().filter((n) => n.kind === 'pan')
  const gain = level.gain.value
  expect(taps).toHaveLength(2)
  clock.currentTime = 0.045
  ear.yaw = Math.PI
  sound.update(game)
  const x = position.positionX.ramps,
    z = position.positionZ.ramps
  expect(x.length).toBeGreaterThan(2)
  expect(x.at(-1)![0]).toBeCloseTo(1.9)
  expect(z.at(-1)![0]).toBeCloseTo(0)
  let previous = [-1.9, 0]
  for (let i = 0; i < x.length; i++) {
    const current = [x[i][0], z[i][0]]
    // A direct left/right crossfade would pass through zero radius.
    const midpoint = current.map((v, k) => 0.5 * (v + previous[k]))
    expect(Math.hypot(...midpoint)).toBeGreaterThan(1.8)
    expect(x[i][1]).toBe(z[i][1])
    expect(x[i][1]).toBeGreaterThan(clock.currentTime)
    previous = current
  }
  for (const tap of taps) expect(tap.pan.ramps.at(-1)![0]).toBeCloseTo(-tap.pan.value)
  const count = x.length
  ear.yaw = -Math.PI + 0.012
  clock.currentTime += 0.025
  sound.update(game)
  expect(x).toHaveLength(count + 1)
  ear.yaw = 0
  clock.currentTime += 0.025
  sound.update(game)
  expect(x.at(-1)![0]).toBeCloseTo(-1.9)
  expect(level.gain.value).toBe(gain)
  expect(level.gain.targets).toHaveLength(0)
  expect(sound.stats().voices).toBe(2)
  source.end()
  const final = x.length
  ear.yaw = 0.6
  clock.currentTime += 0.025
  sound.update(game)
  expect(x).toHaveLength(final)
  sound.dispose()
})

it('darkens a release behind the head and restores its bandwidth on turning back', () => {
  const { clock, sound, game, ear, connected } = setup()
  sound.play({ type: 'shot', actor: 1, x: ear.x, z: ear.z + 6, y: 0.84 * ear.height }, ear)
  const panner = connected().find((node) => node.kind === 'panner')!
  const filter = [...panner.inputs][0].frequency
  expect(filter.value).toBeCloseTo(clock.sampleRate * 0.45)
  ear.yaw = Math.PI
  clock.currentTime = 0.045
  sound.update(game)
  expect(filter.targets[0][0]).toBeCloseTo(15500 - 6 * 370 - 4200)
  expect(filter.targets[0][1]).toBe(clock.currentTime)
  ear.yaw += 0.01
  clock.currentTime += STEP
  sound.update(game)
  expect(filter.targets).toHaveLength(1)
  ear.yaw = 0
  clock.currentTime += STEP
  sound.update(game)
  expect(filter.targets[1][0]).toBeCloseTo(filter.value)
  sound.dispose()
})

it('keeps the emission point fixed, fades it on occlusion and never reacquires it', () => {
  const { clock, sound, game, ear, fire, connected } = setup()
  const shot = fire(1)
  const level = [...shot.outputs][0]
  const position = connected().find((n) => n.kind === 'panner')!
  game.actors[1].x = ear.x + 1
  game.actors[1].z = ear.z + 2
  ear.x += 0.5
  clock.currentTime = 0.04
  sound.update(game)
  expect(position.positionX.ramps.at(-1)![0]).toBeCloseTo(-0.5)
  expect(position.positionZ.ramps.at(-1)![0]).toBeCloseTo(-3)
  const beforeCover = position.positionX.ramps.length
  const cover = cell(ear) + SIZE
  game.maze.walls[cover] = 1
  ear.yaw = 0.25
  clock.currentTime += 0.02
  sound.update(game)
  expect(level.gain.targets.at(-1)![0]).toBe(0)
  game.maze.walls[cover] = 0
  ear.yaw = -1.2
  clock.currentTime += 0.02
  sound.update(game)
  expect(position.positionX.ramps).toHaveLength(beforeCover)
  expect(level.gain.targets).toHaveLength(1)
  sound.dispose()
})

it('keeps the insect and leaf beds in world space without extra voices or wall sends', () => {
  const { clock, sound, game, ear, connected, count } = setup()
  game.maze.walls.fill(0)
  game.tick = 204
  clock.currentTime = game.time
  sound.update(game)
  const sources = connected().filter((n) => n.kind === 'panner')
  expect(sources).toHaveLength(2)
  expect(count('source')).toBe(3)
  expect(count('delay')).toBe(0)
  expect(sources.map((n) => Math.sign(n.positionY.sets[0][0])).sort()).toEqual([-1, 1])
  ear.yaw = Math.PI
  clock.currentTime += STEP
  sound.update(game)
  for (const node of sources) {
    expect(node.positionX.ramps.at(-1)![0]).toBeCloseTo(-node.positionX.sets[0][0])
    expect(node.positionZ.ramps.at(-1)![0]).toBeCloseTo(-node.positionZ.sets[0][0])
  }
  expect(count('source')).toBe(3)
  sound.dispose()
})

it.each([0, 0.8])('anchors the Doppler bend to closest approach at offset %f', (offset) => {
  const { sound, game, ear, sources, connected } = setup()
  ear.vx = 8
  game.arrows.push({
    id: 71, owner: 2, damage: 1, age: STEP,
    x: ear.x - 1.6, y: 0.84 * ear.height, z: ear.z + offset,
    velocity: { x: 48, y: 0, z: 0 },
  })
  sound.update(game)
  const pitch = sources.at(-1)!.playbackRate
  const panner = connected().find((n) => n.kind === 'panner')!
  const [attack, onset] = pitch.sets[0]
  const base = 0.74 + 48 / 130
  expect(onset).toBe(panner.positionX.sets[0][1])
  expect(attack).toBeCloseTo(base * 343 / (343 - 40 * 1.6 / Math.hypot(1.6, offset)))
  expect(pitch.ramps[1][0]).toBeCloseTo(base)
  expect(pitch.ramps[1][1] - onset).toBeCloseTo(1.6 / (48 - ear.vx))
  expect(pitch.ramps.at(-1)![0]).toBeLessThan(base)
  expect(pitch.ramps.at(-1)![1]).toBe(panner.positionX.ramps[0][1])
  expect(pitch.ramps.length).toBeLessThanOrEqual(4)
  sound.dispose()
})

it('leaves wall spill, local sounds and the single moving arrow pass outside the turn scheduler', () => {
  const { clock, sound, game, ear, fire, connected } = setup()
  fire(0)
  fire(1, 5)
  const blocked = connected().find((n) => n.kind === 'panner')!
  expect(blocked.positionX.sets[0][0]).toBe(0)
  game.arrows.push({
    id: 42,
    owner: 3,
    damage: 1,
    age: 0,
    x: ear.x - 1,
    y: 1.2,
    z: ear.z,
    velocity: { x: 34, y: 0, z: 0 },
  })
  clock.currentTime = 0.04
  sound.update(game)
  const passing = connected().find((n) => n.kind === 'panner' && n !== blocked)!
  const [endX, endTime] = passing.positionX.ramps[0]
  expect(endX).toBeCloseTo(-1 + 0.11 * 34)
  expect(endTime - passing.positionX.sets[0][1]).toBeCloseTo(0.11)
  for (const angle of [Math.PI, 1.2, 0]) {
    clock.currentTime += 0.02
    ear.yaw = angle
    sound.update(game)
  }
  expect(blocked.positionX.sets).toHaveLength(1)
  expect(blocked.positionX.ramps).toHaveLength(0)
  expect(passing.positionX.ramps).toEqual([[endX, endTime]])
  expect(connected().filter((n) => n.kind === 'panner')).toHaveLength(2)
  expect(sound.stats().voices).toBe(4)
  sound.dispose()
})

it('retargets a release in flight before onset and bounds automation during catch-up ticks', () => {
  const { clock, sound, game, ear, fire, connected } = setup()
  fire(1, -1.9)
  const pan = connected().find((n) => n.kind === 'panner')!
  const start = pan.positionX.sets[0][1]
  ear.yaw = Math.PI
  sound.update(game)
  expect(pan.positionX.sets.at(-1)![0]).toBeCloseTo(1.9)
  expect(pan.positionX.sets.at(-1)![1]).toBe(start)
  expect(pan.positionX.ramps).toHaveLength(0)
  clock.currentTime = 0.04
  for (let i = 0; i < 10; i++) {
    ear.yaw = 0.1 * i
    sound.update(game)
  }
  expect(pan.positionX.ramps.at(-1)![1] - clock.currentTime).toBeLessThan(0.017)
  clock.currentTime += 0.04
  sound.update(game)
  expect(pan.positionX.ramps.at(-1)![0]).toBeCloseTo(-1.9 * Math.cos(ear.yaw))
  sound.dispose()
})

it('keeps one moving spout, switches to diffuse spill behind a wall, and retires the loop on pause', () => {
  const { sound, game, ear, clock, sources }=setup()
  const source={x:ear.x,y:.06,z:ear.z+2.8}
  const water=clock.createBuffer(1,512)
  const bank=(sound as unknown as {buffers: Map<string,unknown>}).buffers
  bank.set('spout',water)
  const loops=()=>sources.filter(s=>s.buffer===water&&s.loop)
  for(let i=0;i<=20;i++) {
    clock.currentTime=game.time
    sound.fountain([source],.7)
    game.tick++
  }
  expect(loops()).toHaveLength(1)
  game.tick=24
  game.maze.walls[cell(ear)+SIZE]=1
  sound.fountain([source],.7)
  expect(loops()).toHaveLength(2)
  expect(loops()[0].stops).toBeCloseTo(clock.currentTime+.13)
  sound.fountain([source],.7)
  expect(loops()).toHaveLength(2)
  sound.stop()
  expect(loops()[1].stops).toBeDefined()
  sound.dispose()
})
