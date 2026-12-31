import { MATCH_TIME, MAX_CHARGE, SPEEDS, STEP, TAP_SPEED, FULL_SPEED, VISION } from '../config/balance'
import { hasLineOfSight, wallFraction } from '../core/collision'
import { cadence } from '../core/gait'
import { stepIndex, stepLength, stepTicks } from '../core/Footing'
import { media } from '../media'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, rng } from '../core/math'
import { cell, neighbors } from '../core/maze'
import { contactDelay, cutEnd, cutStart, strokeFraction } from '../core/slashTiming'
import type { Actor, Arrow, GameEvent, Maze, Vec2, Vec3 } from '../core/types'
import { matchRelease } from './BowBody'
import { directCutoff, earHeight, ListenerMotion } from './ListenerMotion'
import { NEAR_RANGE, RoomBranches, soundscape, stoneRoom } from './StoneRoom'
import { acceptsBank, cues, synthesizeBank, type Cue, type SampleBank } from './Synthesis'
import { Exertion, loadField, thunderAt, water, woodHits, type FieldCue } from './FieldRecordings'
import { weatherAt } from '../core/Weather'
import { wetnessAt } from '../core/StoneSurface'

export { cues, synthesize, reflections } from './Synthesis'

/** Rotate the world around a stationary Web Audio listener (forward is -Z). */
export function acoustics(maze: Maze, listener: Actor, at: Vec2 & { y?: number; velocity?: Vec3 }) {
  const dx = at.x - listener.x,
    dz = at.z - listener.z
  const y = (at.y ?? 1.15) - earHeight(listener)
  const range = Math.hypot(dx, y, dz)
  if (range >= VISION) return
  const blocked = !hasLineOfSight(maze, listener, at)
  const sn = Math.sin(listener.yaw),
    cs = Math.cos(listener.yaw)
  const ahead = sn * dx + cs * dz
  const v = at.velocity
  const vx = v ? v.x - listener.vx : 0,
    vz = v ? v.z - listener.vz : 0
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
    velocity: v && !blocked ? { x: cs * vx - sn * vz, y: v.y - listener.vy, z: -sn * vx - cs * vz } : undefined,
    gain: 0.84 * (1 - range / VISION) ** 1.5 * (blocked ? 0.19 : 1),
    cutoff: blocked ? 770 : directCutoff(range, -ahead),
  }
}

type Spatial = ReturnType<typeof acoustics>
type Voice = {
  source: AudioBufferSourceNode
  level: GainNode
  direct: AudioNode
  nodes: AudioNode[]
  motion?: ListenerMotion
  flight?: Arrow
  bearing?: { yaw: number; pan: AudioParam }
}
type Release = { actor: number; at: number; onset: number; x: number; z: number; gain: number; voice: Voice }
type Room = {
  input: GainNode
  distant: GainNode
  incidental: GainNode
  ambience: GainNode
  shelter: BiquadFilterNode
  output: GainNode
  wet: GainNode
  air: Voice
  rain?: Voice
  spout?: { position: Vec3; voice: Voice; blocked: boolean }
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
const markers = ['confirm', 'confirmScrape', 'confirmNick'] as const
const PASS_SECONDS = 0.11

// Match pitch to the same ear-relative line as the moving HRTF. The
// radial component vanishes at closest approach, even for a fast arrow.
// Sample either side of that instant to keep the bend tight on near misses.
function passPitch(param: AudioParam, rate: number, space: NonNullable<Spatial>, start: number) {
  const v = space.velocity!
  const speed2 = v.x ** 2 + v.y ** 2 + v.z ** 2
  const closing = -(space.x * v.x + space.y * v.y + space.z * v.z)
  const crossing = closing / speed2
  function pitch(t: number) {
    const range = Math.hypot(space.x + t * v.x, space.y + t * v.y, space.z + t * v.z)
    const radial = (closing - t * speed2) / Math.max(0.16, range)
    return rate * 343 / (343 - radial)
  }
  param.setValueAtTime(pitch(0), start)
  for (const t of [crossing - 0.014, crossing, crossing + 0.014]) {
    if (t > 0 && t < PASS_SECONDS) param.linearRampToValueAtTime(pitch(t), start + t)
  }
  param.linearRampToValueAtTime(pitch(PASS_SECONDS), start + PASS_SECONDS)
}

// These contacts move with the player. Pan the actual impact on the body
// without using the current location of a possibly unseen shooter.
function localPan(ctx: BaseAudioContext, ear: Actor, event: GameEvent, now: number) {
  if (typeof ctx.createStereoPanner !== 'function') return
  if (event.type === 'evade') {
    const air = ctx.createStereoPanner()
    const side = Math.sin((event.yaw ?? ear.yaw) - ear.yaw)
    const duration = stepTicks * STEP
    air.pan.setValueAtTime(.48 * side, now)
    air.pan.linearRampToValueAtTime(-.52 * side, now + duration * .68)
    air.pan.linearRampToValueAtTime(0, now + duration * 1.17)
    return air
  }
  if (event.type === 'slash') {
    const blade = ctx.createStereoPanner()
    const side = 0.44 * (event.side ?? 1)
    // Match the first-person and third-person cuts in bladeStroke().
    blade.pan.setValueAtTime(side, now)
    blade.pan.setValueAtTime(side, now + cutStart)
    blade.pan.linearRampToValueAtTime(-side, now + cutEnd)
    blade.pan.linearRampToValueAtTime(0, now + 0.2)
    return blade
  }
  if (event.type === 'hurt' && event.hit) {
    const impact = ctx.createStereoPanner()
    const dx = event.hit.x - event.x,
      dz = event.hit.z - event.z
    const across = (Math.cos(ear.yaw) * dx - Math.sin(ear.yaw) * dz) / ear.radius
    impact.pan.setValueAtTime(0.52 * clamp(across, -1, 1), now)
    impact.pan.linearRampToValueAtTime(0, now + 0.09)
    return impact
  }
}

// Each foot contact begins with a different attack. Decode the shared set
// once and mix at device rate, never while a foot is touching the ground.
export function layerContact(
  source: Float32Array,
  base: Float32Array,
  frequency: number,
  start: number,
  duration: number,
  wet: number,
  dry = 0.73,
) {
  const offset = Math.round(frequency * start)
  const n = Math.min(source.length - offset, Math.round(frequency * duration))
  const mixed = new Float32Array(Math.max(base.length, n))
  for (let i = 0; i < mixed.length; i++) {
    const edge = i < n ? Math.min(1, i / (frequency * 0.003), (n - 1 - i) / (frequency * 0.026)) : 0
    const detail = i < n ? source[offset + i] * edge * wet : 0
    mixed[i] = Math.tanh((base[i] ?? 0) * dry + detail)
  }
  return mixed
}

// Sustained empty swings have no contact to break up the repeated, bright
// edge of the sleeve recording. Bake several sleeve and air balances at the device rate.
// Keep the original sample clock, transient onset and peak ceiling.
export function brushBlade(source: Float32Array, rate: number, soft: boolean, trailing = false) {
  const out = new Float32Array(source.length)
  const alpha = 1 - Math.exp(-2 * Math.PI * (soft ? 620 : 1820) / rate)
  // The blade keeps its original onset. In the trailing versions,
  // attenuate the initial hiss and open up as the cuff comes through.
  let low = 0
  const lag = Math.round((soft ? .021 : .013) * rate)
  for (let i = 0; i < source.length; i++) {
    const progress = trailing ? clamp(i / (rate * .103), 0, 1) : 0
    const sleeve = trailing && i >= lag ? source[i - lag] * progress * .42 : 0
    low += alpha * (1 + .6 * progress) * (source[i] + sleeve - low)
    const fade = Math.min(1, (source.length - 1 - i) / (0.01 * rate))
    out[i] = (low + (soft ? 0.045 : 0.21) * source[i]) * fade * (trailing ? .34 + progress : 1)
  }
  matchRelease(source, out)
  const gain = soft ? 0.73 : 0.87
  for (let i = 0; i < out.length; i++) out[i] *= gain
  return out
}

export class SoundEngine {
  private ctx?: AudioContext | OfflineAudioContext
  private mix!: DynamicsCompressorNode
  private master!: GainNode
  private meter!: AnalyserNode
  private readonly waveform = new Float32Array(4096)
  private readonly buffers = new Map<Cue | FieldCue | 'wind', AudioBuffer>()
  private readonly exertion = new WeakMap<GameSimulation, Exertion>()
  private readonly movement = rng(0xb45e9a)
  private bows: AudioBuffer[] = []
  private blades: AudioBuffer[][] = []
  private readonly lastBlade = [0, 0]
  private readonly bladeRandom = rng(7189)
  private readonly markerRandom = rng(1324)
  private marker = 0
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
  private readonly insects = rng(1361)
  private readonly passed = new WeakSet<Arrow>()
  private readonly strides = new WeakMap<GameSimulation, Float64Array>()
  private readonly inFlight = new Uint8Array(8)
  private readonly rushes = new Map<number, Voice>()
  private readonly lastStep = new Int8Array(8)
  private readonly armors = new Uint8Array(8)
  private readonly absorbed = new Uint8Array(8)
  private tension?: Voice
  private vanes?: {voice:Voice; filter:BiquadFilterNode}
  private volume = 0.8
  private muted = false
  private steps = 0
  private occluded = 0
  private nextChirp = 0
  private nextRustle = 0
  private readonly markedTick = new WeakMap<GameSimulation, number>()
  private accentTick = -1
  private narrowWin = false

  private get audible() {
    return !this.muted && this.volume > 0
  }

  get foleyReady() {
    return this.layered.size === 3 && this.accents.size === 5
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

  private output(ctx: BaseAudioContext) {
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
  }

  // Independent clock and buses. AudioBuffer contents are immutable after
  // loading and can be shared without a second device or network request.
  offline(ctx: OfflineAudioContext) {
    if (!this.ctx || !this.buffers.size) return
    const mix=new SoundEngine()
    mix.ctx=ctx
    mix.muted=this.muted
    mix.volume=this.volume
    mix.output(ctx)
    for (const [key,sample] of this.buffers) mix.buffers.set(key,sample)
    mix.bows=this.bows.slice()
    mix.blades=this.blades.slice()
    mix.impulse=this.impulse
    return mix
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
    this.output(ctx)
    for (const cue of cues) {
      this.buffers.set(cue, upload(bank.mono[cue]))
      if (cue === 'shot') this.bows = bank.bows.map((body) => upload(body))
    }
    const slash = this.bladeTakes(ctx, this.buffers.get('slash')!)
    this.blades = [slash, slash]
    this.buffers.set('wind', upload(...bank.wind))
    if (typeof ctx.decodeAudioData === 'function') {
      void this.foley(ctx, 'shot', 'string')
      void this.foley(ctx, 'stone', 'stone')
      void this.contacts(ctx, 'steps')
      void this.contacts(ctx, 'tension')
      void this.contacts(ctx, 'blades')
      for (const bank of ['valley', 'shower', 'movement', 'fall', 'cistern'] as const) {
        void loadField(ctx, bank, (name, sample) => {
          if (this.ctx === ctx) this.buffers.set(name, sample)
        })
      }
    }
    this.impulse = upload(...bank.impulse)
    this.openRoom()
  }

  private bladeTakes(ctx: AudioContext, base: AudioBuffer) {
    const data = base.getChannelData(0)
    const take = (soft: boolean, trailing = false) => {
      const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate)
      buffer.getChannelData(0).set(brushBlade(data, ctx.sampleRate, soft, trailing))
      return buffer
    }
    return [base, take(false), take(true), take(false, true), take(true, true)]
  }

  private blade(event: GameEvent, space: Spatial) {
    const hand = event.side === -1 && !space?.blocked ? 1 : 0
    const takes = this.blades[hand]
    if (space) return takes[0]
    if (this.game?.events.some((e) => e.type === 'hurt' && e.source === event.actor)) {
      this.streaks.delete('empty cut')
      return takes[0]
    }
    const count = this.contact('empty cut', 0.36)
    if (!count) this.lastBlade.fill(0)
    // Never repeat a hand's previous take. The first swing after a rest
    // or impact always retains the full recorded attack.
    const index = count ? (this.lastBlade[hand] + 1 + Math.floor(this.bladeRandom() * (takes.length - 1))) % takes.length : 0
    this.lastBlade[hand] = index
    return takes[index]
  }

  private async contacts(ctx: AudioContext, key: 'steps' | 'tension' | 'blades') {
    try {
      const file = await fetch(media('/foley/' + key + '.wav'))
      if (!file.ok) return
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer())
      if (ctx !== this.ctx) return
      const layer = (cue: Cue, offset: number, duration: number, gain: number, dry?: number) => {
        const pcm = layerContact(
          decoded.getChannelData(0),
          this.buffers.get(cue)!.getChannelData(0),
          ctx.sampleRate,
          offset,
          duration,
          gain,
          dry,
        )
        const out = ctx.createBuffer(1, pcm.length, ctx.sampleRate)
        out.getChannelData(0).set(pcm)
        return out
      }
      if (key === 'blades') {
        // Two different sleeve swishes precede the separate leather bite.
        // Build from the same clean attack before replacing either hand.
        if (decoded.getChannelData(0).length < ctx.sampleRate * 0.499) return
        const left = layer('slash', 0, 0.16, 0.76, 0.55)
        const right = layer('slash', 0.16, 0.16, 0.615, 0.55)
        const bite = layer('cleave', 0.32, 0.18, 1.79, 1.01)
        const rebound = layer('backcut', 0.32, 0.18, 1.48, 1.08)
        this.blades = [this.bladeTakes(ctx, right), this.bladeTakes(ctx, left)]
        this.buffers.set('slash', right)
        this.buffers.set('cleave', bite)
        this.buffers.set('backcut', rebound)
        this.layered.add('slash')
        return
      }
      const mix = (cue: Cue, offset: number, duration: number, gain: number, dry?: number) => {
        this.buffers.set(cue, layer(cue, offset, duration, gain, dry))
        this.accents.add(cue)
      }
      if (key === 'steps') {
        // The second take is a much quieter brush of grit. Bring it within
        // 5 dB of the heels without turning up the entire footstep bus.
        mix('step', 0.996, 0.258, 0.84)
        mix('grit', 1.944, 0.258, 2.65, 0.96)
        mix('tread', 2.965, 0.258, 0.84)
        mix('scuff', 3.889, 0.258, 1.03)
      } else {
        mix('draw', 0, MAX_CHARGE, 0.55)
      }
    } catch {
      // Decoding is optional. All contacts already have synthesized buffers.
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
    this.narrowWin = false
    if (!this.strides.has(game)) this.strides.set(game, new Float64Array(game.actors.length))
    if (!this.exertion.has(game)) this.exertion.set(game, new Exertion())
    for (const a of game.actors) {
      this.armors[a.id] = a.armor
      this.inFlight[a.id] = Number(a.y > 0)
    }
    this.lastStep.fill(-1)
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
    const field = soundscape(this.game.maze, this.game.actors[0])
    wet.gain.value = field.wet
    input.connect(output).connect(this.mix)
    input.connect(echoes).connect(wet).connect(output)

    const shelter = ctx.createBiquadFilter()
    shelter.type = 'lowpass'
    shelter.Q.value = -4
    shelter.frequency.value = Math.min(field.cutoff, ctx.sampleRate * 0.45)
    shelter.connect(ambience)
    const air = this.voice('wind', shelter, 0.001)!
    air.level.gain.setTargetAtTime(0.53 * field.wind, ctx.currentTime, 0.27)
    const stone = stoneRoom(ctx, output, input, echoes)
    if (stone) stone.floor.value = field.floor
    this.room = {
      input,
      distant,
      incidental,
      ambience,
      shelter,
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
        for (const bus of [room.input, room.distant, room.incidental, room.ambience, room.shelter, room.wet, room.echoes])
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
    this.rushes.clear()
    this.volley.length = 0
    this.last.clear()
    this.streaks.clear()
    this.accentTick = -1
    this.room = undefined
    this.tension = undefined
    this.vanes = undefined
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
  private voice(
    cue: Cue | FieldCue | 'wind', output: AudioNode, gain: number, rate = 1,
    space?: Spatial, event?: GameEvent, delay = 0, yaw?: number,
  ) {
    const ctx = this.ctx
    const release = cue === 'shot' && space ? space.presence : 0
    const priority = output !== this.room?.ambience && (space?.near || release > 0.5)
    const ownHit = (event?.type === 'hurt' || event?.type === 'shatter') && event.source === 0 && !space?.blocked
    const budget = !space || ownHit ? MAX_VOICES : priority ? MAX_VOICES - 6 : MAX_VOICES - 11
    if (!ctx || !this.audible || this.voices.size >= budget || !this.buffers.has(cue)) return
    const source = ctx.createBufferSource()
    // The shared release remains on the player, distant shots and wall spill.
    const bow = cue === 'shot' && space?.near && event ? this.bows[event.actor - 1] : undefined
    const blade = cue === 'slash' && event ? this.blade(event, space) : undefined
    source.buffer = bow ?? blade ?? this.buffers.get(cue)!
    source.playbackRate.value = rate
    source.loop = cue === 'wind' || cue === 'shower' || cue === 'spout'
    const level = ctx.createGain()
    level.gain.value = gain * (space?.gain ?? 1)
    source.connect(level)
    let direct: AudioNode = level
    let motion: ListenerMotion | undefined
    const branches = this.room?.branches
    const nodes = branches?.track() ?? []
    const start = ctx.currentTime + delay + (space?.delay ?? 0)
    let bearing: Voice['bearing']
    if (space) {
      const filter = ctx.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = Math.min(ctx.sampleRate * 0.45, space.cutoff)
      const panner = ctx.createPanner()
      nodes.push(filter, panner)
      panner.panningModel = space.blocked ? 'equalpower' : 'HRTF'
      panner.rolloffFactor = 0
      // A passing arrow sweeps across the listener during its audible leading edge.
      const position = (param: AudioParam, axis: keyof Vec3) => {
        param.setValueAtTime(space[axis], start)
        if (space.velocity)
          param.linearRampToValueAtTime(space[axis] + PASS_SECONDS * space.velocity[axis], start + PASS_SECONDS)
      }
      position(panner.positionX, 'x')
      position(panner.positionY, 'y')
      position(panner.positionZ, 'z')
      const world = this.room
      if (cue === 'whizz' && space.velocity) passPitch(source.playbackRate, rate, space, start)
      if (world && this.game && space.origin) {
        motion = new ListenerMotion(
          space.origin, this.game.actors[0], panner, start, filter.frequency, ctx.sampleRate * 0.45, space.y,
        )
      }
      const audible = world && !priority && !ownHit && output === world.input ? world.distant : output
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
    } else {
      const side = yaw !== undefined && this.game && typeof ctx.createStereoPanner === 'function'
        ? ctx.createStereoPanner()
        : event && this.game && localPan(ctx, this.game.actors[0], event, start)
      if (side) {
        if (yaw !== undefined && this.game) {
          side.pan.value = .67 * Math.sin(yaw - this.game.actors[0].yaw)
          bearing = { yaw, pan: side.pan }
        }
        // Match the power of the mono bus after equal-power stereo panning.
        level.gain.value *= Math.SQRT2
        level.connect(side)
        nodes.push(side)
        direct = side
      }
      direct.connect(output)
    }
    const voice: Voice = { source, level, direct, nodes, motion, bearing }
    this.voices.add(voice)
    source.onended = () => {
      voice.motion = undefined
      this.voices.delete(voice)
      if (cue === 'shot') this.volley = this.volley.filter((v) => v.voice !== voice)
      source.disconnect()
      level.disconnect()
      branches?.ended(nodes)
    }
    source.start(start)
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

  /** A moving microphone alongside the fletching, only in the replay.
   * Filter the same air as the courtyard, with extra high frequencies
   * over wet stone and a brief rise in level near a reflecting wall. */
  trackShaft(point?:Vec3, velocity?:Vec3) {
    const {room,game,ctx}=this
    if(!room||!ctx||!game)return
    const now=ctx.currentTime
    if(!point || !velocity){
      if(this.vanes){
        const {voice}=this.vanes
        voice.level.gain.setTargetAtTime(0,now,.011)
        voice.source.stop(now+.07)
        this.vanes=undefined
      }
      return
    }
    const speed=Math.hypot(velocity.x,velocity.y,velocity.z)
    if(!this.vanes){
      const filter=ctx.createBiquadFilter()
      filter.type='bandpass'
      filter.Q.value=.71
      const voice=this.voice('wind',filter,.001,2.25)
      if(!voice)return
      filter.connect(room.input)
      voice.nodes.push(filter)
      this.vanes={voice,filter}
    }
    const {voice,filter}=this.vanes
    const dx=1.8*velocity.z/Math.max(1,speed),dz=-1.8*velocity.x/Math.max(1,speed)
    const wall=1-Math.min(1,wallFraction(game.maze,point,dx,dz),wallFraction(game.maze,point,-dx,-dz))
    const skim=clamp(1-point.y/1.04,0,1)
    const wet=skim*wetnessAt(point.x,point.z,weatherAt(game.time).wet)
    const fast=clamp(speed/FULL_SPEED,.08,1.16)
    filter.frequency.setTargetAtTime(530+fast*690+wet*900+wall*325,now,.038)
    voice.source.playbackRate.setTargetAtTime(1.1+1.98*fast+.81*wet,now,.022)
    voice.level.gain.setTargetAtTime((.33+fast*1.7)*(1+.47*wall+.52*skim),now,.024)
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

  private footfall(a: Actor, speed: number, room: Room, space?: Spatial, right = false, impact = 0, sole?: Vec3) {
    const channel = !space ? 'self' : space.near ? 'near' : 'far'
    if (!this.ready('step/' + channel, !space || space.near ? 0.095 : 0.24)) return
    const previous = this.lastStep[a.id]
    const choices = footsteps.length - Number(previous >= 0)
    const sample = (previous + 1 + Math.floor(this.random() * choices)) % footsteps.length
    const level = (0.44 + 0.48 * speed + .52 * impact) * FOOTSTEP_GAIN * (0.74 + 0.34 * this.random())
    const rate = (0.83 + this.random() * 0.32) * (1 - .15 * impact) / Math.sqrt(a.scale)
    const dry = !space && room.stone ? room.stone.boot(right) : room.input
    const foot = this.voice(footsteps[sample], dry, level, rate, space)
    if (!foot) return
    this.lastStep[a.id] = sample
    this.steps++
    if (this.game && (!space || space.near)) {
      room.stone?.reflect(
        foot.direct,
        this.game.maze,
        this.game.actors[0],
        sole ?? { x: a.x, y: 0.09, z: a.z },
        !space,
        foot.nodes,
        foot.motion?.walls,
      )
    }
  }

  private orient(game: GameSimulation, listener: Actor, now: number) {
    for (const voice of this.voices) {
      if (voice.bearing && game.tick % 3 === 0) {
        const { pan, yaw } = voice.bearing
        pan.setTargetAtTime(.67 * Math.sin(yaw - listener.yaw), now, .035)
      }
      if (voice.flight) {
        // The 110 ms sweep is only a prediction. Don't let a shaft continue
        // past the ear after sticking in stone or hitting its target.
        if (game.arrows.includes(voice.flight) && hasLineOfSight(game.maze, listener, voice.flight)) continue
        voice.flight = undefined
        voice.level.gain.setTargetAtTime(0, now, 0.006)
        continue
      }
      if (!voice.motion || voice.motion.update(game.maze, listener, now)) continue
      // The emission point has gone behind cover. Fade the directional
      // remainder once and never reacquire it on the other side of the wall.
      voice.motion = undefined
      voice.level.gain.setTargetAtTime(0, now, 0.004)
      this.volley = this.volley.filter((v) => v.voice !== voice)
    }
  }

  /** The contact is sampled after foot IK, not at the hip or camera. */
  landing(a: Actor, p: Vec3, depth: number, pivot: boolean, impact = 0, right = false) {
    const room = this.room, game = this.game
    if (!game || !room || !a.hp || a.y > 0) return
    if (!impact && stepIndex(a) >= 0 && !pivot) return
    if (!impact && (this.voices.size >= 11 || !this.buffers.has('wet0'))) return
    const space = a.id ? acoustics(game.maze, game.actors[0], p) : undefined
    if (a.id && (!space?.near || space.blocked)) return
    const speed = clamp(Math.hypot(a.vx,a.vz) / SPEEDS[0], 0, 1)
    const load = Math.min(1.26, impact * Math.sqrt(a.scale))
    if (load > 0) {
      // The sole strikes first, the body's weight follows as the knee
      // bends. The low contact survives if the optional recordings failed.
      this.footfall(a, speed, room, space, right, load, p)
      const pitch = (.78 + .09 * this.movement()) / Math.sqrt(a.scale)
      this.voice('floor', room.input, .28 * load * (1 - .33 * depth), pitch, space, undefined, .029)
      if (!a.id && this.voices.size < 12)
        this.voice('wool2', room.incidental, .15 * load, .89 + .19 * this.movement(), undefined, undefined, .054)
    }
    if (depth < .54 && !pivot) return
    if (!this.ready(a.id ? 'wet/near' : 'wet/local', a.id ? .26 : .11)) return
    const energy = (.48 + .52 * speed + .94 * load) * clamp((depth - .4) * 1.7, 0, 1) * (.41 + .59 * depth ** 4)
    const pick = Math.floor(this.movement() * water.length)
    const cue = depth < .54 ? 'scuff' : water[pick]
    this.voice(cue, room.incidental, depth < .54 ? .124 : .24 * energy,
      (.82 + .27 * this.movement()) / Math.sqrt(a.scale), space)
  }

  /** The end is tied to actual displacement. A wall may stop the step
   * many ticks before the end of the nominal swoosh. Never schedule a
   * phantom heel at a point behind the wall or when still in the air. */
  private checkStep(a: Actor, tick: number, grounded: boolean, room: Room, game: GameSimulation) {
    const rush = this.rushes.get(a.id)
    if (!rush) return
    const speed = Math.hypot(a.vx, a.vz)
    if (a.hp && tick >= 0 && tick < stepTicks - 1 && speed > 1.3) return
    this.rushes.delete(a.id)
    const stopped = tick !== stepTicks - 1
    rush.level.gain.setTargetAtTime(0, this.ctx!.currentTime, stopped ? .009 : .035)
    if (!a.hp || !grounded) return
    const p = { x: a.x, y: .09, z: a.z }
    const space = a.id ? acoustics(game.maze, game.actors[0], p) : undefined
    if (a.id && (!space?.near || space.blocked)) return
    const depth = wetnessAt(p.x, p.z, weatherAt(game.time).wet)
    const cue = depth > .48 && this.buffers.has('wet0') ?
      water[Math.floor(this.movement() * water.length)] : 'scuff'
    const mass = Math.sqrt(a.scale)
    const level = (stopped ? .38 : .29) * mass
    const pitch = (a.role === 'assassin' ? 1.04 : .95) / mass
    this.voice(cue, room.input, level, (.83 + .18 * this.movement()) * pitch, space)
    this.voice('floor', room.input, .7 * level * (1 - .47 * depth), .85 * pitch, space, undefined, .016)
  }

  private field(game: GameSimulation, player: Actor, room: Room) {
    const step = this.exertion.get(game)?.step(player, game.time)
    if (step && this.voices.size < 12) {
      this.voice(step.sample, room.incidental, step.gain, step.rate)
    }
    const bolt = thunderAt(game.tick)
    if (bolt && this.voices.size < 14) {
      this.voice('thunder', room.ambience, .53 * bolt.strength, .83 + .22 * bolt.strength,
        undefined, undefined, 0, bolt.yaw)
    }
  }

  private milestones(game: GameSimulation, room: Room) {
    if (this.markedTick.get(game) === game.tick) return
    const { history, tick } = game
    if (game.done) {
      // MatchSession stops the room before the results screen calls end().
      const [winner, runnerUp] = game.rankings()
      this.narrowWin = !winner.id && !!runnerUp && winner.xp - runnerUp.xp <= 3
      this.markedTick.set(game, tick)
      return
    }
    const chain = history.chain > 1 && game.events.some((e) => e.type === 'kill' && e.source === 0)
    const remaining = MATCH_TIME - game.time
    const clock = remaining === 30 || remaining === 10 || remaining === 3 || remaining === 2 || remaining === 1
    if (!history.clutch && !chain && !clock) return
    this.markedTick.set(game, tick)
    // One mono accent at most. Keep both the positional attack and the
    // hit marker clear, and let a close bow duck this incidental bus.
    if (this.voices.size >= 8) return
    if (history.clutch || chain) {
      if (!this.ready('milestone', 0.42)) return
      const accent = this.voice(chain ? 'chain' : 'clutch', room.incidental, 0.72, 1, undefined, undefined, 0.18)
      if (accent) this.accentTick = tick
    } else if (
      this.ctx!.currentTime - (this.last.get('milestone') ?? -Infinity) > 0.58 &&
      !game.events.some((e) => (!e.actor || e.source === 0) && (e.type === 'kill' || e.type === 'hurt'))
    ) {
      this.voice('escapement', room.incidental, remaining <= 3 ? 0.77 : 0.64)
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
      const wasAirborne = this.inFlight[a.id]
      this.inFlight[a.id] = Number(a.y > 0 && a.hp > 0)
      const step = stepIndex(a)
      if (room && this.rushes.size) this.checkStep(a, step, !wasAirborne && !a.y, room, game)
      if (a.hp <= 0) {
        phases[a.id] = 0
        continue
      }
      const pace = Math.min(2.0, Math.hypot(a.vx, a.vz) / SPEEDS[0])
      const speed = Math.min(1, pace)
      const phase = phases[a.id]
      phases[a.id] += STEP * cadence(pace)
      if (!room) continue
      if (!a.id && !wasAirborne && a.y > 0 && a.vy > 0 && this.voices.size < 12) {
        this.voice(this.buffers.has('wool3') ? 'wool3' : 'scuff',
          room.incidental, .145, 1.18 + .14 * this.movement())
      }
      // Keep the running clock aligned with the rig and reel while aloft.
      // Touchdown will be voiced once at the solved boot in WorldScene.
      if (wasAirborne || a.y > 0 || step >= 0 || speed < 0.1) continue
      const approach = Math.cos(phase)
      if (approach * Math.cos(phases[a.id]) > 0) continue
      if (!a.id) {
        this.footfall(a, speed, room, undefined, approach > 0)
      } else if (distanceSq(player, a) <= 15 ** 2) {
        const space = acoustics(game.maze, player, { x: a.x, z: a.z, y: 0.09 })
        if (space && (!contact || space.gain > contact.space.gain)) contact = { actor: a, speed, space }
      }
    }

    if (!room) return
    if (contact) this.footfall(contact.actor, contact.speed, room, contact.space)
    this.field(game, player, room)
    for (const arrow of game.arrows) {
      if (arrow.owner === 0 || this.passed.has(arrow) || distanceSq(player, arrow) > 2.1 ** 2) continue
      const space = acoustics(game.maze, player, arrow)
      if (!space?.velocity) continue
      this.passed.add(arrow)
      const v = space.velocity
      const closing = -(space.x * v.x + space.y * v.y + space.z * v.z)
      if (closing <= 0) continue
      // Distance to the line of flight at closest approach, in ear space.
      const speed = Math.hypot(v.x, v.y, v.z)
      const distance2 = space.x ** 2 + space.y ** 2 + space.z ** 2 - (closing / speed) ** 2
      const proximity = clamp(1 - distance2 / 2.1 ** 2, 0, 1)
      if (proximity < 0.05 || !this.ready('pass', PASS_SECONDS)) continue
      const gain = proximity * Math.min(1, 0.45 + speed / 90)
      const shaft = arrow.velocity
      const rate = 0.74 + Math.hypot(shaft.x, shaft.y, shaft.z) / 130
      const pass = this.voice('whizz', room.input, gain, rate, space)
      if (pass) pass.flight = arrow
    }
    this.milestones(game, room)
    if (game.tick % 12 !== 0) return
    const field = soundscape(game.maze, player)
    const now = this.ctx.currentTime
    const weather = weatherAt(game.time)
    const gust = .33 + .44 * weather.gust
    if (weather.rain > .002 && !room.rain && this.voices.size < 12)
      room.rain = this.voice('shower', room.ambience, .001)
    room.rain?.level.gain.setTargetAtTime(.36 * weather.rain * (.6 + .36 * field.wind), now, .31)
    if (!weather.rain && room.rain) {
      room.rain.source.stop(now + .29)
      room.rain = undefined
    }
    room.air.level.gain.setTargetAtTime(gust * field.wind, now, 0.34)
    room.shelter.frequency.setTargetAtTime(Math.min(field.cutoff, this.ctx.sampleRate * 0.45), now, 0.24)
    room.wet.gain.setTargetAtTime(field.wet, now, 0.18)
    room.stone?.floor.setTargetAtTime(field.floor, now, 0.18)
    if (game.time >= this.nextChirp) {
      this.nextChirp = game.time + 5 + this.random() * 10
      const angle = this.insects() * Math.PI * 2
      const source = { x: player.x + Math.cos(angle) * 2, y: 0.25, z: player.z + Math.sin(angle) * 2 }
      const space = acoustics(game.maze, player, source)
      if (space) this.voice('cricket', room.ambience, 0.48, 0.82 + this.random() * 0.25, space)
    }
    if (game.time >= this.nextRustle) {
      this.nextRustle = game.time + 2.6 + this.random() * 4
      const angle = this.random() * Math.PI * 2
      const source = { x: player.x + Math.cos(angle) * 1.5, y: 3.6, z: player.z + Math.sin(angle) * 1.5 }
      const space = acoustics(game.maze, player, source)
      if (space) this.voice('leaves', room.ambience, 0.72, 0.68 + this.random() * 0.46, space)
    }
  }

  /** Only the nearest audible outlet owns a loop. A bend in the lane
   * replaces its moving HRTF path with a quieter, low-passed spill. */
  fountain(sources: readonly Vec3[], flow: number) {
    const game = this.game, room = this.room, ctx = this.ctx
    if (!room || !game || !ctx || !this.buffers.has('spout') || game.tick % 4) return
    const listener = game.actors[0]
    let best = NEAR_RANGE ** 2, point: Vec3 | undefined
    for (const at of sources) {
      const d2 = distanceSq(listener,at) + (at.y-earHeight(listener))**2
      if (d2 < best) {
        best = d2
        point = at
      }
    }
    const space = point && acoustics(game.maze,listener,point)
    const now = ctx.currentTime
    if (room.spout && (!space || !point || room.spout.position !== point ||
        room.spout.blocked !== space.blocked || (!space.blocked && !room.spout.voice.motion))) {
      const prior = room.spout.voice
      prior.level.gain.setTargetAtTime(0,now,.022)
      prior.source.stop(now+.13)
      room.spout = undefined
    }
    if (!space || !point) return
    const amount = Math.max(0,1-Math.sqrt(best)/NEAR_RANGE)
    if (!room.spout && amount > .025) {
      const voice = this.voice('spout',room.ambience,.0001,.9+.1*Math.sin(point.x*2.94),space)
      if (voice) room.spout = {position:point,voice,blocked:space.blocked}
    }
    if (!room.spout) return
    const gain = (.061+.255*flow)*amount*amount*space.gain
    room.spout.voice.level.gain.setTargetAtTime(gain,now,.064)
  }

  resonance(at: Vec2) {
    if (!this.game || !this.room) return
    const site = acoustics(this.game.maze,this.game.actors[0],{ ...at, y:.25 })
    if (!site || site.blocked) return
    this.voice('waterRush',this.room.input,.66,.81,site)
    this.voice('ward',this.room.incidental,.26,.68,site,undefined,.032)
  }

  rend(at:Vec3,length:number,delay:number) {
    if(!this.game||!this.room||this.voices.size>13)return
    const space=acoustics(this.game.maze,this.game.actors[0],at)
    if(!space||space.blocked||space.delay>14/343)return
    const slice=length>.11
    this.voice(slice?'wool2':'wool0',this.room.incidental,.42,slice?1.18:1.54,space,undefined,delay)
    this.voice('wool3',this.room.incidental,slice?.25:.14,.81,space,undefined,delay+.095)
  }

  crunch(at:Vec3,count:number) {
    if (!this.room || !this.game || !count)return
    const here=acoustics(this.game.maze,this.game.actors[0],at)
    if(!here || here.blocked || !here.near && here.delay>8/343)return
    const rate=1.04+.19*this.movement()
    this.voice('crunch',this.room.input,.41+Math.min(3,count)*.086,rate,here)
  }

  shaftDrop(at:Vec3, energy:number, water:number) {
    if (!this.room || !this.game || this.voices.size>10 || !this.ready('shaft landing',.084))return
    const location=acoustics(this.game.maze,this.game.actors[0],at)
    if(!location||location.blocked)return
    this.voice('tap',this.room.incidental,.24*energy*(1-.6*water),.63+this.movement()*.19,location)
    if(water>.54)this.voice('wet0',this.room.incidental,.094*water*energy,1.46,location)
  }

  play(event: GameEvent, listener: Actor, surface?: 'stone' | 'oak' | 'paving' | 'iron' | 'shield' | 'glass'): void {
    if (!this.room || !this.game) return
    const { type, actor, source } = event
    if (type === 'chime') {
      const d = Math.sqrt(distanceSq(listener, event))
      const yaw = Math.atan2(event.x - listener.x, event.z - listener.z)
      const delay = d / 343
      // The high bell is a public signal. Only the strike at the wall
      // and flapping at the square are masked by neighbouring buildings.
      const space = acoustics(this.game.maze, listener, event)
      const pitch = [ .71, .86, 1.03 ][event.plaza ?? 0]
      this.voice('toll', this.room.input, .74 / (1 + d * .047), pitch, undefined, undefined, delay, yaw)
      if (space && !space.blocked) {
        this.voice('chip', this.room.incidental, .61, .92, space)
        this.voice('wings', this.room.incidental, .69, .91, space, undefined, .12)
      }
      if (d < 39) this.voice('raven', this.room.ambience, .27/(1+.074*d), .93, undefined, undefined, 1.27 + delay, yaw)
      return
    }
    if (type === 'shot') this.orient(this.game, listener, this.ctx!.currentTime)
    if (type === 'shatter') {
      const site = acoustics(this.game.maze, listener, event)
      if (!site) return
      const caught=source===listener.id && actor!==listener.id && !site.blocked
      if(!this.ready(caught ? 'interception' : 'broken arrow', .084))return
      const force=event.incoming?clamp(Math.hypot(event.incoming.x,event.incoming.y,event.incoming.z)/FULL_SPEED,.25,1):.74
      // Through a wall only the usual attenuated crack survives. Keep
      // the direct transient at the actual point of the intercepted hit.
      const attack=(.71+.33*force)*(caught?1.6:1)
      const rate=.93+.23*this.movement()-.14*force
      const snap=this.voice(this.buffers.has('split')?'split':'fracture',this.room.input,attack,rate,site,event)
      if (snap && !site.blocked) this.voice('deflect', this.room.incidental, caught?.54:.27, 1.18+.13*force, site, undefined, .014)
      return
    }
    const local = actor === listener.id && type !== 'impact'
    if (source === listener.id && (type === 'hurt' || type === 'kill') && this.ready('confirm', 0.055)) {
      // The impact is already varied, but the earlier dry confirmation
      // would otherwise be sample-identical on every hit, four per second.
      const repeat = listener.role === 'assassin' && this.contact('blade marker', 0.54)
      this.marker = repeat ? (this.marker + 1 + Math.floor(this.markerRandom() * 2)) % markers.length : 0
      this.voice(markers[this.marker], this.room.output, 1)
    }
    const contact = type === 'hurt' && source === listener.id ? event.hit : undefined
    const space = local ? undefined : acoustics(this.game.maze, listener, contact ?? event)
    if (!local && !space) return
    if (type === 'power' && event.value && event.power !== 'leopard') return
    // A bot hitting another bot must not spend our material-contact slot.
    // Keep one cue per sweep when the player strikes several targets at once.
    const ownHit = type === 'hurt' && source === listener.id && !space?.blocked
    const channel = local ? 'self/' : ownHit ? 'contact/' : space?.near ? 'near/' : space?.blocked ? 'blocked/' : 'far/'
    const broken = type === 'hurt' && event.armorBroken
    const melee = !event.returned && (type === 'hurt' || type === 'kill') &&
      source !== undefined && this.game.actors[source]?.role === 'assassin'
    const slash = melee && this.game.events.find((e) => e.type === 'slash' && e.actor === source)
    // Victims arrive in actor order. Spend the one material slot on the
    // first body the blade actually reaches, keeping a separate break slot.
    if (ownHit && slash) {
      const fraction = (e: GameEvent) => strokeFraction(slash, slash.yaw ?? 0, slash.side ?? 1, e)
      const here = fraction(event)
      if (this.game.events.some((e) =>
        e !== event && e.type === 'hurt' && e.source === source &&
        !!e.armorBroken === !!broken && fraction(e) < here,
      )) return
    }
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
    let cue: Cue | FieldCue,
      volume = 1,
      delay = 0,
      rate = 0.95 + this.random() * 0.1
    if (slash) delay = contactDelay(slash, slash.yaw ?? 0, slash.side ?? 1, event)
    switch (type) {
      case 'kick': {
        const a=this.game.actors[actor]
        const wood=surface==='oak'||surface==='shield'
        cue=wood ? woodHits[Math.floor(this.movement()*woodHits.length)] : surface==='iron' ? 'chip' : 'mortar'
        volume=local?.59:.46
        rate*=(wood?.91:1.23)/Math.sqrt(a.scale)
        if(local||space?.near){
          this.voice('scuff',this.room.incidental,.42,1.42/Math.sqrt(a.scale),space)
          const wake=this.voice('rush',this.room.input,local?.56:.41,1.38/Math.sqrt(a.scale),space,undefined,.009)
          if(wake)this.rushes.set(actor,wake)
        }
        break
      }
      case 'evade': {
        const a = this.game.actors[actor]
        const travel = Math.hypot(a.vx, a.vz) * STEP * stepTicks / stepLength
        const airborne = (event.y ?? a.y) > 0
        cue = 'rush'
        rate *= (a.role === 'assassin' ? 1.05 : .97) / Math.sqrt(a.scale)
        volume = (local ? .85 : .67) * clamp(.63 + .4 * travel, .61, 1.08)
        if ((local || space?.near) && this.voices.size < 12) {
          const cloth = a.role === 'assassin' ? 'wool1' : 'wool0'
          this.voice(cloth, this.room.incidental, .186, 1.2 * rate, space, undefined, .032)
          if (!airborne) {
            const depth = wetnessAt(event.x, event.z, weatherAt(this.game.time).wet)
            const heel = depth > .48 && this.buffers.has('wet0') ? 'wet1' : 'grit'
            this.voice(heel, this.room.input, .31, 1.22 * rate, space)
            if (depth>.52 && travel>.52)
              this.voice('waterRush', this.room.incidental, .31*depth, 1.25*rate, space, undefined, .028)
          }
        }
        break
      }
      case 'deflect':
        cue='parry'
        rate*=1.09
        volume=1.2
        if(this.voices.size<13)this.voice('dropRight',this.room.incidental,.44,1.37,space,undefined,.011)
        break
      case 'shot': {
        const speed = event.shotSpeed ?? TAP_SPEED
        const pull = clamp((speed - TAP_SPEED) / (FULL_SPEED - TAP_SPEED), 0, 1)
        volume = (0.68 + 0.42 * pull) * (local ? 1 : 0.85 + 0.28 * (space?.presence ?? 0))
        rate *= (1.08 - 0.22 * pull) * (local || space?.blocked ? 1 : 0.88 + (actor % 4) * 0.075)
        cue = 'shot'
        break
      }
      case 'impact': {
        const height = event.y ?? 1
        if (height < .03 && this.voices.size < 10) {
          const waterLevel = wetnessAt(event.x, event.z, weatherAt(this.game.time).wet)
          if (waterLevel >= .54)
            this.voice('wet2', this.room.incidental, .31 * waterLevel, 1.43, space)
        }
        const count = this.contact('surface/' + actor, 0.56)
        const exposed = neighbors(this.game.maze, cell(event)).length >= 3
        if(surface==='glass'){
          cue='glass'
          if(!space?.blocked){
            this.voice('dropRight',this.room.incidental,.4,1.18,space,undefined,.015)
            const fall=Math.sqrt(2*height/9.8)
            const ground=acoustics(this.game.maze,listener,{x:event.x,z:event.z,y:.02})
            if(ground&&!ground.blocked){
              this.voice('glass',this.room.incidental,.221,1.46,ground,undefined,fall-.044)
              this.voice('tap',this.room.incidental,.27,.89,ground,undefined,fall+.027)
            }
          }
        }else if(surface==='iron') {
          cue=this.buffers.has('dropRight')?'dropRight':'parry'
          rate*=1.18
        } else if (surface==='shield' && this.buffers.has('shieldKnock')) {
          cue = 'shieldKnock'
          rate *= .84
        } else if ((surface==='oak'||surface==='shield') && this.buffers.has('oak0')) {
          cue=woodHits[Math.floor(this.movement()*woodHits.length)]
        } else if (height < 0.03) cue = count % 2 ? 'grit' : 'floor'
        else if (space?.blocked || height < 0.37) cue = 'mortar'
        else if (height > 2.6 || count % 2) cue = 'chip'
        else cue = 'stone'
        volume = (exposed ? 0.95 : 1) * (count ? 0.84 : 1)
        // Keep wall spill anonymous. A visible fast shaft strikes harder
        // and excites a lower ring than a barely drawn shot.
        const v = event.incoming
        if (v && !space?.blocked) {
          const force = clamp((Math.hypot(v.x, v.y, v.z) - TAP_SPEED) / (FULL_SPEED - TAP_SPEED), 0, 1)
          volume *= 0.71 + 0.29 * force
          rate *= 1.07 - 0.14 * force
          if (height > .24 && (surface === 'stone' || surface === 'iron') && force > .63 &&
            this.voices.size < 11 && this.ready('splintering shaft',.16))
            this.voice('split', this.room.incidental, .28*force, 1.05*rate, space, undefined, .018)
        }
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
        const count = this.contact('hit/' + actor + '/' + source, 0.54)
        const returning = count % 2 === 1
        const armor = event.armorLost ?? (this.absorbed[actor] || this.game.actors[actor].armor)
        const heavy = (event.value ?? 1) > 1
        // Start the swing and the hit marker immediately. Only the actual
        // blade contact arrives as the wrist sweeps across the body.
        if (melee && !slash) delay = returning ? 0.043 : 0.052
        if (broken) cue = 'fracture'
        else if (armor) cue = melee ? 'parry' : returning ? 'deflect' : 'shield'
        else if (melee) cue = returning ? 'backcut' : 'cleave'
        else {
          cue = returning ? 'brush' : 'hurt'
          if (heavy) rate *= returning ? 0.81 : 0.92
        }
        if (!local) volume = source === listener.id ? 0.79 : 0.55
        if (broken || (heavy && !returning)) volume *= 1.09
        else if (returning && !heavy) volume *= 0.84
        break
      }
      case 'kill':
        // Leave space after the body impact for the local award. If that
        // accent yielded to a busy room, keep the ordinary defeat tail.
        cue = source === listener.id && this.accentTick === this.game.tick ? 'fall' : 'kill'
        if (this.game.actors[actor].role==='assassin' && (local||space?.near) && this.voices.size<12){
          this.voice('dropRight',this.room.incidental,.28,.86,space,undefined,.39)
          this.voice('dropLeft',this.room.incidental,.19,.81,space,undefined,.43)
        }
        if (melee) delay = slash ? delay + 0.026 : 0.078
        break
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
        // Leave room for the material transient when a swing connects.
        if (local && this.game.events.some((e) => e.type === 'hurt' && e.source === actor)) volume *= 0.68
        break
      }
      default:
        cue = type
    }
    // Remote debris and bot-on-bot hits yield to a nearby threat. Keep both
    // the player's direct hits and their own missed shots on the normal path.
    if (!local && type === 'hurt' && source !== listener.id) volume *= 0.65
    const background =
      space?.near && actor !== listener.id && source !== listener.id && (type === 'impact' || type === 'hurt')
    if (background && type === 'impact') volume *= 0.76
    const physical = local && (type === 'shot' || type === 'hurt' || type === 'slash' || type === 'evade' || type === 'kick')
    const dry = physical && this.room.stone ? this.room.stone.direct : this.room.input
    const played = this.voice(cue, background ? this.room.incidental : dry, volume, rate, space, event, delay)
    if (played && type === 'evade') this.rushes.set(actor, played)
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
    const cue = won ? (this.narrowWin ? 'narrowWin' : 'win') : 'lose'
    if (this.ctx) this.voice(cue, this.mix, cue === 'narrowWin' ? 0.9 : 1)
    this.narrowWin = false
  }

  /** Post-master game output only. Recording never requests a microphone. */
  capture() {
    const ctx = this.ctx
    if (!ctx || !('createMediaStreamDestination' in ctx)) return
    const bus = ctx.createMediaStreamDestination()
    this.meter.connect(bus)
    return {
      track: bus.stream.getAudioTracks()[0],
      disconnect: () => {
        this.meter.disconnect(bus)
        bus.stream.getTracks().forEach(track => track.stop())
      },
    }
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
      field: this.buffers.size - cues.length - 1,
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
    this.blades.length = 0
    if (this.ctx && 'close' in this.ctx) void this.ctx.close().catch(() => {})
    this.ctx = undefined
  }
}
