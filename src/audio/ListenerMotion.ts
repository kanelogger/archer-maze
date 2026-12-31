import { STEP, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import type { Actor, Maze, Vec2 } from '../core/types'

export interface WallPan {
  param: AudioParam
  x: number
  z: number
}

const shortest = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))

export function earHeight(actor: Actor) {
  return actor.y + actor.height * .84
}

// Positive Z is behind the stationary Web Audio listener.
export function directCutoff(range: number, z: number) {
  return 15500 - 370 * range - 4200 * Math.max(0, z / Math.max(range, 1))
}

/** A contact stays where it happened, even when the archer runs away.
 * Only the listener moves. Never consult an opponent's live coordinates. */
export class ListenerMotion {
  readonly walls: WallPan[] = []
  private lastX: number
  private lastZ: number
  private lastY: number
  private readonly sourceY: number
  private yaw: number
  private scheduled: number
  private cutoff: number

  constructor(
    private readonly origin: Vec2,
    ear: Actor,
    private readonly panner: PannerNode,
    private readonly onset: number,
    private readonly frequency: AudioParam,
    private readonly ceiling: number,
    height: number,
  ) {
    this.yaw = ear.yaw
    this.lastX = ear.x
    this.lastZ = ear.z
    this.lastY = earHeight(ear)
    this.sourceY = this.lastY + height
    this.scheduled = onset
    this.cutoff = frequency.value
  }

  update(maze: Maze, ear: Actor, now: number) {
    const y = earHeight(ear)
    if (ear.x === this.lastX && ear.z === this.lastZ && ear.yaw === this.yaw && y === this.lastY) return true
    const dx = this.origin.x - ear.x,
      dz = this.origin.z - ear.z
    const radius = Math.hypot(dx, dz)
    const range = Math.hypot(radius, this.sourceY - y)
    if (range >= VISION || !hasLineOfSight(maze, ear, this.origin)) return false

    // Multiple simulation ticks can share an audio quantum. Don't queue
    // progressively older poses when a frame is catching up.
    const start = Math.max(this.scheduled, now)
    const end = now <= this.onset ? this.onset : Math.min(start + 0.012, now + STEP)
    if (end < start || (end === start && now > this.onset)) return true
    if (this.lastY !== y) {
      // A jump lifts the listener, not a shaft already lodged in the wall.
      if (end === this.onset) this.panner.positionY.setValueAtTime(this.sourceY - y, end)
      else {
        if (start > this.scheduled) this.panner.positionY.setValueAtTime(this.sourceY - this.lastY, start)
        this.panner.positionY.linearRampToValueAtTime(this.sourceY - y, end)
      }
    }
    const u = this.origin.x - this.lastX,
      v = this.origin.z - this.lastZ
    const previous = Math.hypot(u, v)
    const angle = Math.atan2(u, v) - this.yaw
    const delta = shortest(Math.atan2(dx, dz) - ear.yaw - angle)
    const turn = shortest(ear.yaw - this.yaw)
    // Keep the filter in step with a changing bearing. Skip imperceptible
    // retunes, especially when the device sample rate caps both directions.
    const cutoff = Math.min(this.ceiling, directCutoff(range, -Math.cos(angle + delta) * radius))
    if (Math.abs(cutoff - this.cutoff) > this.cutoff * 0.015) {
      if (end === this.onset) this.frequency.setValueAtTime(cutoff, end)
      else this.frequency.setTargetAtTime(cutoff, start, 0.01)
      this.cutoff = cutoff
    }
    // Chord interpolation straight across a half-turn crosses the listener.
    // Subdivide the shorter arc, keeping each chord within 30 degrees.
    const n =
      end === this.onset
        ? 1
        : Math.max(1, Math.ceil(Math.max(Math.abs(delta), Math.abs(turn)) / (Math.PI / 6)))
    for (let i = start > this.scheduled ? 0 : 1; i <= n; i++) {
      const t = i / n,
        at = start + t * (end - start)
      const azimuth = angle + delta * t
      const distance = previous + (radius - previous) * t
      const x = Math.sin(azimuth) * distance,
        z = -Math.cos(azimuth) * distance
      if (i === 0 || end === this.onset) {
        this.panner.positionX.setValueAtTime(x, at)
        this.panner.positionZ.setValueAtTime(z, at)
      } else {
        this.panner.positionX.linearRampToValueAtTime(x, at)
        this.panner.positionZ.linearRampToValueAtTime(z, at)
      }
      for (const wall of this.walls) {
        const yaw = this.yaw + turn * t
        const pan = Math.cos(yaw) * wall.x - Math.sin(yaw) * wall.z
        if (i === 0 || end === this.onset) wall.param.setValueAtTime(pan, at)
        else wall.param.linearRampToValueAtTime(pan, at)
      }
    }
    this.scheduled = end
    this.lastX = ear.x
    this.lastZ = ear.z
    this.lastY = y
    this.yaw = ear.yaw
    return true
  }
}
