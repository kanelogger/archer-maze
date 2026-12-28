import { MAX_CHARGE, SPEEDS, STEP, TAP_SPEED, FULL_SPEED, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { media } from '../media'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, rng } from '../core/math'
import { cell, neighbors } from '../core/maze'
import type { Actor, Arrow, GameEvent, Maze, Vec2, Vec3 } from '../core/types'
import { matchRelease } from './BowBody'
import { ListenerMotion } from './ListenerMotion'
import { enclosure, NEAR_RANGE, RoomBranches, stoneRoom } from './StoneRoom'
import { acceptsBank, cues, synthesizeBank, type Cue, type SampleBank } from './Synthesis'

export { cues, synthesize, reflections } from './Synthesis'

/** Rotate the world around a stationary Web Audio listener (forward is -Z). */
export function acoustics(maze: Maze, listener: Actor, at: Vec2 & { y?: number; velocity?: Vec3 }) {
  const dx = at.x - listener.x,
    dz = at.z - listener.z
  const y = (at.y ?? 1.15) - listener.height * 0.84
  const range = Math.hypot(dx, y, dz)
  if (range >= VISION) return
  const blocked = !hasLineOfSight(maze, listener, at)
  const sn = Math.sin(listener.yaw),
    cs = Math.cos(listener.yaw)
  const ahead = sn * dx + cs * dz
  const behind = Math.max(0, -ahead / Math.max(range, 1))
  const v = at.velocity
  const near = !blocked && range <= NEAR_RANGE
  return {
    // Only the muffled, non-directional spill reaches the listener through
    // stone. Never announce an unseen archer's exact bearing through a wall.
    x: blocked ? 0 : cs * dx - sn * dz,
    y,
    z: blocked ? -range : -ahead,
    blocked,
    delay: range / 343,
    near,
    origin: near && !v ? { x: at.x, z: at.z } : undefined,
    presence: blocked ? 0 : clamp((13 - range) / 7, 0, 1),
    velocity: v && !blocked ? { x: cs * v.x - sn * v.z, y: v.y, z: -sn * v.x - cs * v.z } : undefined,
    gain: 0.84 * (1 - range / VISION) ** 1.5 * (blocked ? 0.19 : 1),
    cutoff: blocked ? 770 : 15500 - 370 * range - 4200 * behind,
  }
}

type Spatial = ReturnType<typeof acoustics>
type Voice = {
  source: AudioBufferSourceNode
  level: GainNode
  direct: AudioNode
  nodes: AudioNode[]
  motion?: ListenerMotion
}
type Release = { actor: number; at: number; onset: number; x: number; z: number; gain: number; voice: Voice }
type Room = {
  input: GainNode
  distant: GainNode
  incidental: GainNode
  ambience: GainNode
  output: GainNode
  wet: GainNode
  air: Voice
  stone: ReturnType<typeof stoneRoom>
  echoes: ConvolverNode
  branches: RoomBranches
}
const MAX_VOICES = 20
const NEAR_COOLDOWN = 0.092
// Set the contact level before the direct and reflected paths split.
// Other archers also get distance and wall attenuation in voice().
const FOOTSTEP_GAIN = 0.32
const footsteps = ['step', 'grit', 'tread', 'scuff'] as const

// Each foot contact begins with a different attack. Decode the shared set
// once and mix at device rate, never while a foot is touching the ground.
export function layerContact(
  source: Float32Array,
  base: Float32Array,
  frequency: number,
  start: number,
  duration: number,
  wet: number,
) {
  const offset = Math.round(frequency * start)
  const n = Math.min(source.length - offset, Math.round(frequency * duration))
  const mixed = new Float32Array(Math.max(base.length, n))
  for (let i = 0; i < mixed.length; i++) {
    const edge = i < n ? Math.min(1, i / (frequency * 0.003), (n - 1 - i) / (frequency * 0.026)) : 0
    const detail = i < n ? source[offset + i] * edge * wet : 0
    mixed[i] = Math.tanh((base[i] ?? 0) * 0.73 + detail)
  }
  return mixed
}

export class SoundEngine {
  private ctx?: AudioContext
  private mix!: DynamicsCompressorNode
  private master!: GainNode
  private meter!: AnalyserNode
  private readonly waveform = new Float32Array(4096)
  private readonly buffers = new Map<Cue | 'wind', AudioBuffer>()
  private bows: AudioBuffer[] = []
  private readonly prepared = new Map<number, SampleBank>()
  private finishPrime?: (completed: boolean) => void
  private usedPreparedRate = 0
  private readonly layered = new Set<Cue>()
  private readonly accents = new Set<Cue>()
  private impulse!: AudioBuffer
  private room?: Room
  private readonly retiring = new Set<() => void>()
  private game?: GameSimulation
  private readonly voices = new Set<Voice>()
  private volley: Release[] = []
  private readonly last = new Map<string, number>()
  private readonly streaks = new Map<string, { time: number; count: number }>()
  private readonly random = rng(6042)
  private readonly passed = new WeakSet<Arrow>()
  private readonly strides = new WeakMap<GameSimulation, Float64Array>()
  private readonly armors = new Uint8Array(8)
  private readonly absorbed = new Uint8Array(8)
  private tension?: Voice
  private volume = 0.8
  private muted = false
  private steps = 0
  private occluded = 0
  private nextChirp = 0
  private nextRustle = 0

  private get audible() {
    return !this.muted && this.volume > 0
  }

  /** Precompute the two common output rates while the title is visible.
   * No audio device, decoded media or match state is needed on this path. */
  prime(): Promise<boolean> {
    if (
      this.ctx ||
      this.finishPrime ||
      this.prepared.size ||
      typeof AudioContext === 'undefined' ||
      typeof Worker === 'undefined'
    ) {
      return Promise.resolve(false)
    }
    const rates = [48000, 44100]
    return new Promise((resolve) => {
      let worker: Worker
      try {
        worker = new Worker(new URL('./SoundWorker.ts', import.meta.url), { type: 'module' })
      } catch {
        resolve(false)
        return
      }
      const finish = (completed: boolean) => {
        if (this.finishPrime !== finish) return
        this.finishPrime = undefined
        worker.terminate()
        resolve(completed)
      }
      this.finishPrime = finish
      worker.onerror = (event) => {
        event.preventDefault()
        finish(false)
      }
      worker.onmessageerror = () => finish(false)
      worker.onmessage = ({ data }: MessageEvent<SampleBank>) => {
        if (this.finishPrime !== finish) return
        if (!acceptsBank(data, rates[this.prepared.size])) return finish(false)
        this.prepared.set(data.rate, data)
        if (this.prepared.size === rates.length) finish(true)
      }
      try {
        worker.postMessage(rates)
      } catch {
        finish(false)
      }
    })
  }

  // The context and synthesis cache survive rematches. A disabled device is optional.
  unlock(): void {
    if (!this.ctx) {
      if (typeof AudioContext === 'undefined') return
      try {
        this.ctx = new AudioContext()
      } catch {
        return
      }
      this.prepare(this.ctx)
    }
    void this.ctx.resume().catch(() => {})
  }

  private prepare(ctx: AudioContext) {
    // Never wait for background work or resample the wrong bank. Drop both
    // rate references immediately; the device buffers survive rematches.
    this.finishPrime?.(false)
    const prepared = this.prepared.get(ctx.sampleRate)
    this.prepared.clear()
    this.usedPreparedRate = prepared?.rate ?? 0
    const bank = prepared ?? synthesizeBank(ctx.sampleRate)
    const upload = (...channels: Float32Array[]) => {
      const buffer = ctx.createBuffer(channels.length, channels[0].length, ctx.sampleRate)
      for (let c = 0; c < channels.length; c++) buffer.getChannelData(c).set(channels[c])
      return buffer
    }
    this.mix = ctx.createDynamicsCompressor()
    this.mix.threshold.value = -15
    this.mix.ratio.value = 8
    this.mix.attack.value = 0.003
    this.mix.release.value = 0.13
    const ceiling = ctx.createWaveShaper()
    ceiling.curve = Float32Array.from({ length: 2049 }, (_, i) => 0.94 * Math.tanh((i - 1024) / 940))
    this.master = ctx.createGain()
    this.master.gain.value = this.muted ? 0 : this.volume
    this.meter = ctx.createAnalyser()
    this.meter.fftSize = this.waveform.length
    this.mix.connect(ceiling).connect(this.master).connect(this.meter).connect(ctx.destination)
    for (const cue of cues) {
      this.buffers.set(cue, upload(bank.mono[cue]))
      if (cue === 'shot') this.bows = bank.bows.map((body) => upload(body))
    }
    this.buffers.set('wind', upload(...bank.wind))
    if (typeof ctx.decodeAudioData === 'function') {
      void this.foley(ctx, 'shot', 'string')
      void this.foley(ctx, 'stone', 'stone')
      void this.contacts(ctx, 'steps')
      void this.contacts(ctx, 'tension')
    }
    this.impulse = upload(...bank.impulse)
    this.openRoom()
  }

  private async contacts(ctx: AudioContext, key: 'steps' | 'tension') {
    try {
      const file = await fetch(media('/foley/' + key + '.wav'))
      if (!file.ok) return
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer())
      if (ctx !== this.ctx) return
      const mix = (cue: Cue, offset: number, duration: number, gain: number) => {
        const pcm = layerContact(
          decoded.getChannelData(0),
          this.buffers.get(cue)!.getChannelData(0),
          ctx.sampleRate,
          offset,
          duration,
          gain,
        )
        const out = ctx.createBuffer(1, pcm.length, ctx.sampleRate)
        out.getChannelData(0).set(pcm)
        this.buffers.set(cue, out)
        this.accents.add(cue)
      }
      if (key === 'steps') {
        const marks = [0.996, 1.944, 2.965, 3.889]
        footsteps.forEach((cue, i) => mix(cue, marks[i], 0.258, 0.84))
      } else {
        mix('draw', 0, MAX_CHARGE, 0.55)
      }
    } catch {
      // Decoding is optional. All five cues already have synthesized buffers.
    }
  }

  // Keep every shot a single spatialized source. Mix the dry transients once,
  // leaving the procedural layers available during loading or if decoding fails.
  private async foley(ctx: AudioContext, cue: 'shot' | 'stone', name: string) {
    try {
      const response = await fetch(media('/foley/' + name + '.wav'))
      if (!response.ok) return
      const dry = await ctx.decodeAudioData(await response.arrayBuffer())
      if (ctx !== this.ctx) return
      const samples = dry.getChannelData(0)
      const layers: [Cue, number, number][] =
        cue === 'shot'
          ? [['shot', 1.14, 0.45]]
          : [
              ['stone', 1.14, 0.32],
              ['chip', 0.81, 0.72],
              ['mortar', 0.46, 0.85],
            ]
      for (const [key, original, synthetic] of layers) {
        const layer = (body: AudioBuffer) => {
          const resonance = body.getChannelData(0)
          const mix = ctx.createBuffer(1, Math.max(samples.length, resonance.length), ctx.sampleRate)
          const channel = mix.getChannelData(0)
          for (let i = 0; i < channel.length; i++) {
            channel[i] = (samples[i] ?? 0) * original + (resonance[i] ?? 0) * synthetic
          }
          return mix
        }
        const mix = layer(this.buffers.get(key)!)
        if (key === 'shot') {
          const reference = mix.getChannelData(0)
          this.bows = this.bows.map((body) => {
            const result = layer(body)
            matchRelease(reference, result.getChannelData(0))
            return result
          })
        }
        this.buffers.set(key, mix)
      }
      this.layered.add(cue)
    } catch {
      // The room stays usable offline with the synthesized source.
    }
  }

  start(game: GameSimulation): void {
    this.stop()
    this.game = game
    if (!this.strides.has(game)) this.strides.set(game, new Float64Array(game.actors.length))
    for (const a of game.actors) this.armors[a.id] = a.armor
    this.steps = this.occluded = 0
    this.nextChirp = game.time + 3.2
    this.nextRustle = game.time + 1.8
    this.openRoom()
  }

  stop(): void {
    this.closeRoom()
    this.game = undefined
  }

  private openRoom() {
    if (!this.ctx || !this.game || this.room || !this.audible) return
    const ctx = this.ctx
    const input = ctx.createGain(),
      output = ctx.createGain(),
      wet = ctx.createGain()
    const distant = ctx.createGain(),
      incidental = ctx.createGain(),
      ambience = ctx.createGain()
    distant.connect(input)
    incidental.connect(input)
    ambience.connect(output)
    const echoes = ctx.createConvolver()
    echoes.normalize = false
    echoes.buffer = this.impulse
    wet.gain.value = 0.22 + 0.27 * enclosure(this.game.maze, this.game.actors[0])
    input.connect(output).connect(this.mix)
    input.connect(echoes).connect(wet).connect(output)

    const air = this.voice('wind', ambience, 0.001)!
    air.level.gain.setTargetAtTime(0.56, ctx.currentTime, 0.27)
    const stone = stoneRoom(ctx, output, input, echoes)
    this.room = {
      input,
      distant,
      incidental,
      ambience,
      output,
      wet,
      air,
      stone,
      echoes,
      branches: new RoomBranches(ctx),
    }
  }

  private closeRoom() {
    if (!this.ctx) return
    const now = this.ctx.currentTime
    const room = this.room
    if (room) {
      room.output.gain.setTargetAtTime(0, now, 0.004)
      room.branches.fade()
      // The wind shares the existing 25 ms fade deadline. Capture this
      // particular graph; its ended callback can follow a quick restart.
      const disconnect = () => {
        this.retiring.delete(disconnect)
        room.air.source.removeEventListener('ended', disconnect)
        room.output.disconnect()
        room.branches.dispose()
        room.stone?.disconnect()
        for (const bus of [room.input, room.distant, room.incidental, room.ambience, room.wet, room.echoes])
          bus.disconnect()
      }
      if (this.ctx.state === 'closed') disconnect()
      else {
        this.retiring.add(disconnect)
        room.air.source.addEventListener('ended', disconnect, { once: true })
      }
    }
    for (const voice of this.voices) {
      voice.level.gain.setTargetAtTime(0, now, 0.004)
      voice.source.stop(now + 0.025)
    }
    this.voices.clear()
    this.volley.length = 0
    this.last.clear()
    this.streaks.clear()
    this.room = undefined
    this.tension = undefined
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    this.refreshVolume()
  }

  setVolume(value: number): void {
    if (!Number.isFinite(value)) return
    this.volume = clamp(value, 0, 1)
    this.refreshVolume()
  }

  private refreshVolume() {
    if (!this.ctx) return
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.009)
    if (!this.audible) this.closeRoom()
    else this.openRoom()
  }

  // Separate budgets keep distant and occluded cues from saturating the
  // foreground. Six voices stay available to the player in a crowded plaza.
  private voice(cue: Cue | 'wind', output: AudioNode, gain: number, rate = 1, space?: Spatial, archer = 0) {
    const ctx = this.ctx
    const release = cue === 'shot' && space ? space.presence : 0
    const priority = space?.near || release > 0.5
    const budget = !space ? MAX_VOICES : priority ? MAX_VOICES - 6 : MAX_VOICES - 11
    if (!ctx || !this.audible || this.voices.size >= budget) return
    const source = ctx.createBufferSource()
    // The shared release remains on the player, distant shots and wall spill.
    const bow = cue === 'shot' && space?.near ? this.bows[archer - 1] : undefined
    source.buffer = bow ?? this.buffers.get(cue)!
    source.playbackRate.value = rate
    source.loop = cue === 'wind'
    const level = ctx.createGain()
    level.gain.value = gain * (space?.gain ?? 1)
    source.connect(level)
    let direct: AudioNode = level
    let motion: ListenerMotion | undefined
    const branches = this.room?.branches
    const nodes = branches?.track() ?? []
    if (space) {
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = Math.min(ctx.sampleRate * 0.45, space.cutoff)
      const panner = ctx.createPanner()
      nodes.push(filter, panner)
      panner.panningModel = space.blocked ? 'equalpower' : 'HRTF'
      panner.rolloffFactor = 0
      // A passing arrow sweeps across the listener during its audible leading edge.
      const start = ctx.currentTime + space.delay
      const position = (param: AudioParam, axis: keyof Vec3) => {
        param.setValueAtTime(space[axis], start)
        if (space.velocity)
          param.linearRampToValueAtTime(space[axis] + 0.11 * space.velocity[axis], start + 0.11)
      }
      position(panner.positionX, 'x')
      position(panner.positionY, 'y')
      position(panner.positionZ, 'z')
      const world = this.room
      if (world && this.game && space.origin && output !== world.ambience && cue !== 'whizz') {
        motion = new ListenerMotion(space.origin, this.game.actors[0], panner, start)
      }
      const audible = world && !priority && output === world.input ? world.distant : output
      if (release > 0) {
        // Keep the directional attack of a close string above the lower
        // thump of stone without scaling the whole mix or adding a voice.
        const snap = ctx.createBiquadFilter()
        nodes.push(snap)
        snap.type = 'highshelf'
        snap.frequency.value = 2250
        snap.gain.value = 4.2 * release
        level.connect(snap).connect(filter)
      } else level.connect(filter)
      filter.connect(panner).connect(audible)
      direct = panner
      if (space.blocked) this.occluded++
    } else level.connect(output)
    const voice: Voice = { source, level, direct, nodes, motion }
    this.voices.add(voice)
    source.onended = () => {
      voice.motion = undefined
      this.voices.delete(voice)
      if (cue === 'shot') this.volley = this.volley.filter((v) => v.voice !== voice)
      source.disconnect()
      level.disconnect()
      branches?.ended(nodes)
    }
    source.start(ctx.currentTime + (space?.delay ?? 0))
    return voice
  }

  draw(active: boolean): void {
    if (!active && this.tension && this.ctx) {
      this.tension.level.gain.setTargetAtTime(0, this.ctx.currentTime, 0.004)
      if (this.voices.has(this.tension)) this.tension.source.stop(this.ctx.currentTime + 0.024)
      this.tension = undefined
    }
    if (active && this.room && !this.tension) this.tension = this.voice('draw', this.room.input, 1)
  }

  private ready(key: string, cooldown: number) {
    const now = this.ctx!.currentTime
    if (now - (this.last.get(key) ?? -Infinity) < cooldown) return false
    this.last.set(key, now)
    return true
  }

  // A single near/shot cooldown would silence an attack from the other
  // side. Keep at most two distinct bearings, still coalescing neighbours
  // within the same 60-degree cone and duplicate emissions from one bow.
  private canHearBow(actor: number, bearing: Vec2) {
    const now = this.ctx!.currentTime
    this.volley = this.volley.filter((v) => now - v.at < NEAR_COOLDOWN && this.voices.has(v.voice))
    if (!this.volley.length) return true
    const previous = this.volley[0]
    if (this.volley.length >= 2 || previous.actor === actor) return false
    const dot = previous.x * bearing.x + previous.z * bearing.z
    const magnitude = Math.hypot(previous.x, previous.z) * Math.hypot(bearing.x, bearing.z)
    return dot < 0.5 * magnitude
  }

  private placeBow(actor: number, bearing: Vec2 & { delay: number }, voice: Voice) {
    const at = this.ctx!.currentTime
    const gain = voice.level.gain.value
    const previous = this.volley[0]
    if (previous) {
      // Split nominal power before either attack arrives whenever possible.
      // Smooth the change for a staggered release already reaching the ear.
      const first = previous.voice.level.gain
      if (at <= previous.onset) first.value = previous.gain * Math.SQRT1_2
      else first.setTargetAtTime(previous.gain * Math.SQRT1_2, at, 0.004)
      voice.level.gain.value = gain * Math.SQRT1_2
    }
    this.volley.push({ actor, at, onset: at + bearing.delay, x: bearing.x, z: bearing.z, gain, voice })
  }

  private revealRelease(room: Room, space: NonNullable<Spatial>) {
    if (space.presence <= 0 || !this.ready('bow focus', 0.23)) return
    const onset = this.ctx!.currentTime + space.delay
    // Keep the direct arrival clear, then let debris and the wind back in.
    // The wet return, footsteps, damage to the player and hit confirms stay live.
    room.incidental.gain.setTargetAtTime(1 - 0.68 * space.presence, onset, 0.009)
    room.incidental.gain.setTargetAtTime(1, onset + 0.125, 0.089)
    room.ambience.gain.setTargetAtTime(1 - 0.31 * space.presence, onset, 0.026)
    room.ambience.gain.setTargetAtTime(1, onset + 0.102, 0.14)
  }

  // Track audible contacts per actor, not per channel. A distant pickup
  // must never turn the player's next crystal into a repeat.
  private contact(key: string, window: number) {
    const time = this.ctx!.currentTime
    const recent = this.streaks.get(key)
    const count = recent && time - recent.time < window ? recent.count + 1 : 0
    this.streaks.set(key, { time, count })
    return count
  }

  private footfall(a: Actor, speed: number, room: Room, space?: Spatial) {
    const channel = !space ? 'self' : space.near ? 'near' : 'far'
    if (!this.ready('step/' + channel, !space || space.near ? 0.095 : 0.24)) return
    const cue = footsteps[Math.floor(this.random() * footsteps.length)]
    const level = (0.44 + 0.48 * speed) * FOOTSTEP_GAIN * (0.74 + 0.34 * this.random())
    const rate = (0.83 + this.random() * 0.32) / Math.sqrt(a.scale)
    const dry = !space && room.stone ? room.stone.direct : room.input
    const foot = this.voice(cue, dry, level, rate, space)
    if (!foot) return
    this.steps++
    if (this.game && (!space || space.near)) {
      room.stone?.reflect(
        foot.direct,
        this.game.maze,
        this.game.actors[0],
        { x: a.x, y: 0.09, z: a.z },
        !space,
        foot.nodes,
        foot.motion?.walls,
      )
    }
  }

  private orient(game: GameSimulation, listener: Actor, now: number) {
    for (const voice of this.voices) {
      if (!voice.motion || voice.motion.update(game.maze, listener, now)) continue
      // The emission point has gone behind cover. Fade the directional
      // remainder once and never reacquire it on the other side of the wall.
      voice.motion = undefined
      voice.level.gain.setTargetAtTime(0, now, 0.004)
      this.volley = this.volley.filter((v) => v.voice !== voice)
    }
  }

  /** One update per simulation step, independent of display refresh rate. */
  update(game: GameSimulation): void {
    const room = this.room
    if (!this.ctx || game !== this.game) return
    const phases = this.strides.get(game)!
    const player = game.actors[0]
    if (room) this.orient(game, player, this.ctx.currentTime)
    let contact: { actor: Actor; speed: number; space: NonNullable<Spatial> } | undefined
    for (const a of game.actors) {
      this.absorbed[a.id] = Number(a.armor < this.armors[a.id] && a.hp > 0)
      this.armors[a.id] = a.armor
      if (a.hp <= 0) {
        phases[a.id] = 0
        continue
      }
      const pace = Math.min(2.0, Math.hypot(a.vx, a.vz) / SPEEDS[0])
      const speed = Math.min(1, pace)
      const phase = phases[a.id]
      phases[a.id] += STEP * pace * 14
      if (!room || speed < 0.1 || Math.cos(phase) * Math.cos(phases[a.id]) > 0) continue
      if (!a.id) {
        this.footfall(a, speed, room)
      } else if (distanceSq(player, a) <= 15 ** 2) {
        const space = acoustics(game.maze, player, { x: a.x, z: a.z, y: 0.09 })
        if (space && (!contact || space.gain > contact.space.gain)) contact = { actor: a, speed, space }
      }
    }

    if (!room) return
    if (contact) this.footfall(contact.actor, contact.speed, room, contact.space)
    for (const arrow of game.arrows) {
      if (arrow.owner === 0 || this.passed.has(arrow) || distanceSq(player, arrow) > 2.1 ** 2) continue
      this.passed.add(arrow)
      const space = acoustics(game.maze, player, arrow)
      if (space && !space.blocked && this.ready('pass', 0.11)) {
        const speed = Math.hypot(arrow.velocity.x, arrow.velocity.z)
        this.voice('whizz', room.input, 0.45 + speed / 90, 0.74 + speed / 130, space)
      }
    }
    if (game.tick % 12 !== 0) return
    const open = neighbors(game.maze, cell(player)).length >= 3
    const gust = 0.53 + 0.14 * Math.sin(0.83 * game.time) + 0.1 * Math.sin(0.33 * game.time)
    room.air.level.gain.setTargetAtTime(gust * (open ? 1.3 : 0.82), this.ctx.currentTime, 0.34)
    const amount = enclosure(game.maze, player)
    room.wet.gain.setTargetAtTime(0.22 + 0.27 * amount, this.ctx.currentTime, 0.18)
    if (game.time >= this.nextChirp) {
      this.nextChirp = game.time + 5 + this.random() * 10
      this.voice('cricket', room.ambience, 0.28, 0.82 + this.random() * 0.25)
    }
    if (game.time >= this.nextRustle) {
      this.nextRustle = game.time + 2.6 + this.random() * 4
      const angle = this.random() * Math.PI * 2
      const source = { x: player.x + Math.cos(angle) * 1.5, y: 3.6, z: player.z + Math.sin(angle) * 1.5 }
      const space = acoustics(game.maze, player, source)
      if (space) this.voice('leaves', room.ambience, 0.72, 0.68 + this.random() * 0.46, space)
    }
  }

  play(event: GameEvent, listener: Actor): void {
    if (!this.room || !this.game) return
    const { type, actor, source } = event
    if (type === 'shot') this.orient(this.game, listener, this.ctx!.currentTime)
    const local = actor === listener.id && type !== 'impact'
    if (source === listener.id && (type === 'hurt' || type === 'kill') && this.ready('confirm', 0.055)) {
      this.voice('confirm', this.room.output, 1)
    }
    const space = local ? undefined : acoustics(this.game.maze, listener, event)
    if (!local && !space) return
    if (type === 'power' && event.value && event.power !== 'leopard') return
    const channel = local ? 'self/' : space?.near ? 'near/' : space?.blocked ? 'blocked/' : 'far/'
    const broken = type === 'hurt' && event.armorBroken
    // Compare bearings in world axes. Head-space X/Z belong to different
    // frames when the player turns between releases. Panning stays local.
    const directBow =
      type === 'shot' && space?.near
        ? { x: event.x - listener.x, z: event.z - listener.z, delay: space.delay }
        : undefined
    if (directBow) {
      if (!this.canHearBow(actor, directBow)) return
    } else {
      const cooldown = local ? 0.055 : space?.near ? NEAR_COOLDOWN : 0.165
      if (!this.ready(channel + (broken ? 'fracture' : type), cooldown)) return
    }
    // Pull back the distant field briefly, without gating any cue at the ear.
    if ((local || space?.near) && (type === 'shot' || type === 'hurt') && this.ready('duck', 0.12)) {
      const now = this.ctx!.currentTime,
        gain = this.room.distant.gain
      gain.setTargetAtTime(0.42, now, 0.012)
      gain.setTargetAtTime(1, now + 0.1, 0.125)
    }
    let cue: Cue,
      volume = 1,
      rate = 0.95 + this.random() * 0.1
    switch (type) {
      case 'shot': {
        const arrow = this.game.arrows.find((a) => a.owner === actor && a.age <= STEP)
        const speed = arrow ? Math.hypot(arrow.velocity.x, arrow.velocity.y, arrow.velocity.z) : TAP_SPEED
        const pull = clamp((speed - TAP_SPEED) / (FULL_SPEED - TAP_SPEED), 0, 1)
        volume = (0.68 + 0.42 * pull) * (local ? 1 : 0.85 + 0.28 * (space?.presence ?? 0))
        rate *= (1.08 - 0.22 * pull) * (local || space?.blocked ? 1 : 0.88 + (actor % 4) * 0.075)
        cue = 'shot'
        break
      }
      case 'impact': {
        const height = event.y ?? 1
        const count = this.contact('surface/' + actor, 0.56)
        const exposed = neighbors(this.game.maze, cell(event)).length >= 3
        if (height < 0.03) cue = count % 2 ? 'grit' : 'floor'
        else if (space?.blocked || height < 0.37) cue = 'mortar'
        else if (height > 2.6 || count % 2) cue = 'chip'
        else cue = 'stone'
        volume = (exposed ? 0.95 : 1) * (count ? 0.84 : 1)
        break
      }
      case 'xp': {
        let total = 0
        for (const e of this.game.events) {
          if (e.type === 'xp' && e.actor === actor) total += e.value ?? 1
        }
        const value = Math.max(total, event.value ?? 1)
        const count = this.contact('crystal/' + actor, 1.05)
        cue = value >= 4 ? 'cluster' : count % 3 === 1 ? 'splinter' : count % 3 === 2 ? 'shimmer' : 'xp'
        rate *= 0.91 + 0.14 * this.random()
        volume = (local ? 1 : 0.56) * (value >= 4 ? 1.08 : count > 0 ? 0.87 : 1)
        break
      }
      case 'hurt': {
        const count = this.contact('hit/' + actor, 0.54)
        const armor = event.armorLost ?? (this.absorbed[actor] || this.game.actors[actor].armor)
        const heavy = (event.value ?? 1) > 1
        const melee = source !== undefined && this.game.actors[source]?.role === 'assassin'
        if (broken) cue = 'fracture'
        else if (armor) {
          cue = count % 2 && !heavy ? 'deflect' : 'shield'
          if (melee) rate *= 1.08
        } else if (melee) cue = 'cleave'
        else cue = count % 2 && !heavy ? 'brush' : 'hurt'
        if (!local) volume = source === listener.id ? 0.79 : 0.55
        volume *= heavy || broken ? 1.09 : count > 0 ? 0.84 : 1
        break
      }
      case 'power':
        switch (event.power) {
          case 'armor':
            cue = 'ward'
            break
          case 'speed':
            cue = 'respawn'
            rate *= 1.28
            break
          case 'claw':
            cue = 'claw'
            break
          case 'growth':
            cue = 'heal'
            rate *= 0.63
            break
          case 'leopard':
            cue = 'leopard'
            break
          default:
            cue = 'heal'
        }
        break
      case 'slash': {
        const claw = !!this.game.actors[actor]?.claw
        cue = 'slash'
        rate *= (event.side === -1 ? 0.96 : 1.04) * (claw ? 0.94 : 1)
        volume = (local ? 0.92 : 0.78) * (claw ? 1.08 : 1)
        break
      }
      default:
        cue = type
    }
    // Remote debris and bot-on-bot hits yield to a nearby threat. Keep both
    // the player's direct hits and their own missed shots on the normal path.
    if (!local && type === 'hurt') volume *= 0.65
    const background =
      space?.near && actor !== listener.id && source !== listener.id && (type === 'impact' || type === 'hurt')
    if (background && type === 'impact') volume *= 0.76
    const physical = local && (type === 'shot' || type === 'hurt' || type === 'slash')
    const dry = physical && this.room.stone ? this.room.stone.direct : this.room.input
    const played = this.voice(cue, background ? this.room.incidental : dry, volume, rate, space, actor)
    if (played && directBow) this.placeBow(actor, directBow, played)
    if (played && (physical || directBow || (type === 'slash' && space?.near))) {
      this.room.stone?.reflect(
        played.direct,
        this.game.maze,
        listener,
        event.hit ?? event,
        local,
        played.nodes,
        played.motion?.walls,
      )
    }
    if (played && space && type === 'shot') this.revealRelease(this.room, space)
  }

  ui(): void {
    if (this.ctx && this.ready('ui', 0.05)) this.voice('ui', this.mix, 1)
  }

  end(won: boolean): void {
    this.stop()
    if (this.ctx) this.voice(won ? 'win' : 'lose', this.mix, 1)
  }

  stats() {
    const foley = this.layered.size
    let peak = 0,
      sum = 0
    if (this.ctx) {
      this.meter.getFloatTimeDomainData(this.waveform)
      for (const sample of this.waveform) {
        peak = Math.max(peak, Math.abs(sample))
        sum += sample * sample
      }
    }
    const db = (v: number) => Math.round(20 * Math.log10(Math.max(v, 1e-6)))
    return {
      state: this.ctx?.state ?? 'off',
      preparedRates: [...this.prepared.keys()],
      usedPreparedRate: this.usedPreparedRate,
      active: !!this.room,
      volume: this.volume,
      muted: this.muted,
      foley,
      accents: this.accents.size,
      voices: this.voices.size,
      steps: this.steps,
      occluded: this.occluded,
      peakDb: db(peak),
      rmsDb: db(Math.sqrt(sum / this.waveform.length)),
    }
  }

  dispose(): void {
    this.finishPrime?.(false)
    this.prepared.clear()
    this.usedPreparedRate = 0
    this.stop()
    // Closing the device may prevent a scheduled ended event from firing.
    for (const disconnect of this.retiring) disconnect()
    this.layered.clear()
    this.accents.clear()
    this.buffers.clear()
    this.bows.length = 0
    void this.ctx?.close().catch(() => {})
    this.ctx = undefined
  }
}
