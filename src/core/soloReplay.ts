import { MATCH_TIME, STEP } from '../config/balance'
import { cameraPose } from './cameraPose'
import { GameSimulation } from './GameSimulation'
import { forward } from './math'
import type { Actor, Command, Role } from './types'

export const MATCH_TICKS = Math.round(MATCH_TIME / STEP)
export const MIN_PITCH = -40 * (Math.PI / 180)
export const MAX_PITCH = 25 * (Math.PI / 180)

export interface SoloInput {
  f: number
  r: number
  yaw: number
  pitch: number
  held: boolean
  pressed: boolean
  release: boolean
  cancel: boolean
  evade: boolean
  jump: boolean
}

// Both paths derive movement and draw state from keys. Never replay positions,
// velocities, hit events, camera coordinates or scores.
export function commandFromKeys(input: SoloInput, camera?: Command['camera']): Command {
  const { f, r, yaw, pitch, held, pressed, release, cancel, evade, jump } = input
  const toward = forward(yaw)
  const length = Math.max(1, Math.hypot(f, r))
  return {
    move: {
      x: (f * toward.x + r * toward.z) / length || 0,
      z: (f * toward.z - r * toward.x) / length || 0,
    },
    yaw, pitch, draw: held || release, pressed, held, cancel, release, camera,
    ...(evade ? { evade } : {}),
    ...(jump ? { jump } : {}),
  }
}

// Big-endian runs: u16 tick count, u16 keys, f64 yaw, f64 pitch. Preserve
// angles exactly, including when rendering skips steps. No wall-clock input.
const STRIDE = 20
const HELD = 16, PRESS = 32, RELEASE = 64, CANCEL = 128, EVADE = 256, JUMP = 512, RESET = 1024
const IDLE = 4
const MAX_BYTES = STRIDE * MATCH_TICKS

export class ReplayRecorder {
  private data = new DataView(new ArrayBuffer(MAX_BYTES))
  private size = 0
  private ticks = 0
  private reset = false

  // Pause and camera mode lower the bow *between* two simulation steps.
  interrupt() {
    this.reset = true
  }

  record(input?: SoloInput) {
    const yaw = input?.yaw ?? 0
    const pitch = input?.pitch ?? 0
    let keys = this.reset ? RESET : 0
    this.reset = false
    keys |= input ? (input.f + 1) * 3 + input.r + 1 : IDLE
    if (input?.held) keys |= HELD
    if (input?.pressed) keys |= PRESS
    if (input?.release) keys |= RELEASE
    if (input?.cancel) keys |= CANCEL
    if (input?.evade) keys |= EVADE
    if (input?.jump) keys |= JUMP

    const last = this.size - STRIDE
    const { data } = this
    this.ticks++
    if (last >= 0 && data.getUint16(last + 2) === keys &&
        Object.is(data.getFloat64(last + 4), yaw) && Object.is(data.getFloat64(last + 12), pitch)) {
      data.setUint16(last, data.getUint16(last) + 1)
      return
    }
    data.setUint16(this.size, 1)
    data.setUint16(this.size + 2, keys)
    data.setFloat64(this.size + 4, yaw)
    data.setFloat64(this.size + 12, pitch)
    this.size += STRIDE
  }

  // Practice gets a private copy of the already played prefix.
  branch(seed: number, role: Role, end: number) {
    if (!Number.isInteger(end) || end < 0 || end > this.ticks) throw new InvalidReplay()
    return new PlaybackCursor(seed, role, new DataView(this.data.buffer.slice(0,this.size)), end)
  }

  encode(): string {
    if (this.ticks !== MATCH_TICKS) throw Error('Incomplete match')
    const bytes = new Uint8Array(this.data.buffer, 0, this.size)
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }
    return btoa(binary)
  }
}

export class InvalidReplay extends Error {}

function decode(encoded: string) {
  if (!encoded || encoded.length > 4 * Math.ceil(MAX_BYTES / 3)) throw new InvalidReplay()
  let binary: string
  try {
    binary = atob(encoded)
  } catch {
    throw new InvalidReplay()
  }
  if (binary.length % STRIDE || btoa(binary) !== encoded) throw new InvalidReplay()
  const data = new DataView(Uint8Array.from(binary, c => c.charCodeAt(0)).buffer)
  let ticks = 0
  let held = false
  for (let i = 0; i < data.byteLength; i += STRIDE) {
    const count = data.getUint16(i)
    const keys = data.getUint16(i + 2)
    const yaw = data.getFloat64(i + 4)
    const pitch = data.getFloat64(i + 12)
    if (!count || keys >= RESET * 2 || (keys & 15) > 8 ||
        !Number.isFinite(yaw) || Math.abs(yaw) > 1e6 ||
        !Number.isFinite(pitch) || pitch < MIN_PITCH || pitch > MAX_PITCH ||
        ((keys & CANCEL) && (keys & (PRESS | HELD | RELEASE))) ||
        ((keys & PRESS) && !(keys & (HELD | RELEASE)))) throw new InvalidReplay()
    // A held button or a release must originate from a sampled press. A
    // quick tap can contain both edges, even on consecutive simulation ticks.
    if (keys & RESET) held = false
    if (!(keys & PRESS) && (
      (!held && (keys & (HELD | RELEASE))) ||
      ((keys & RELEASE) && (count > 1 || (keys & HELD)))
    )) throw new InvalidReplay()
    held = !!(keys & HELD)
    ticks += count
  }
  if (ticks !== MATCH_TICKS) throw new InvalidReplay()
  return data
}

/** A bounded, forward-only cursor. Full playback exhausts it synchronously.
 * A local retake may reconstruct a late turn in small rendering budgets. */
export class PlaybackCursor {
  readonly game: GameSimulation
  arm: number
  private offset = 0
  private remaining = 0
  private reset = false
  private command?: Command
  private readonly camera = (actor: Actor) => cameraPose(this.game.maze, actor, this.arm, STEP)

  constructor(seed: number, private role: Role, private data: DataView, readonly end: number) {
    this.game = new GameSimulation(seed, false, role)
    this.arm = cameraPose(this.game.maze, this.game.actors[0], Infinity, 0).distance
  }

  advance() {
    if (this.game.tick >= this.end || this.game.done) return false
    if (this.remaining === 0) {
      const i = this.offset
      if (i >= this.data.byteLength) throw new InvalidReplay()
      const keys = this.data.getUint16(i + 2)
      const direction = keys & 15
      if (this.role !== 'archer' && (keys & CANCEL)) throw new InvalidReplay()
      this.command = commandFromKeys({
        f: Math.floor(direction / 3) - 1, r: direction % 3 - 1,
        yaw: this.data.getFloat64(i + 4), pitch: this.data.getFloat64(i + 12),
        held: !!(keys & HELD), pressed: !!(keys & PRESS), release: !!(keys & RELEASE),
        cancel: !!(keys & CANCEL), evade: !!(keys & EVADE), jump: !!(keys & JUMP),
      }, this.camera)
      this.remaining = this.data.getUint16(i)
      this.reset = !!(keys & RESET)
      this.offset += STRIDE
    }
    const player = this.game.actors[0]
    if (this.reset) this.game.cancelDraw()
    this.game.step(player.hp ? this.command : undefined)
    this.arm = this.camera(player).distance
    this.remaining--
    return true
  }
}

export function replaySolo(seed: number, role: Role, encoded: string) {
  const replay = new PlaybackCursor(seed, role, decode(encoded), MATCH_TICKS)
  while (replay.advance()) { /* exhaust the validated recording */ }
  if (!replay.game.done) throw new InvalidReplay()
  return replay.game
}
