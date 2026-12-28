import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { SPEEDS, STEP } from '../config/balance'
import { clamp } from '../core/math'
import type { Actor } from '../core/types'

export const STEP_RATE = 14
export const MAX_STRIDE_SCALE = 2
export const strideSpeed = (a: Actor) =>
  a.hp ? clamp(Math.hypot(a.vx, a.vz) / SPEEDS[0], 0, MAX_STRIDE_SCALE) : 0

const TAU = 2 * Math.PI
const flight = (t: number) => t * t * (3 - 2 * t)

/**
 * Alternate contact with an airborne recovery. Hold a planted boot in world
 * coordinates, even when the hips turn. Changing direction or teleporting
 * releases the foot rather than stretching the shin.
 */
export class Boot {
  readonly ankle = new Vector3()
  private readonly last = new Vector3()
  private readonly visual = new Vector3()
  grounded = false
  angle = 0
  yaw = 0
  private lastCycle = 0
  private rest = true
  constructor(readonly side: number) {}

  advance(a: Actor, phase: number, scale: number, raised: number) {
    this.last.copyFrom(this.ankle)
    const speed = strideSpeed(a),
      active = speed > 0.06
    const x = Math.sin(a.yaw),
      z = Math.cos(a.yaw)
    const progress = (phase + TAU + (this.side === 1 ? 0 : Math.PI) - Math.PI / 2) % TAU
    const strideLength = SPEEDS[0] / (STEP_RATE * scale)
    const span = clamp(0.656 / strideLength, 0.68, Math.PI * 0.91)
    const contact = active && progress <= span
    const tangent = Math.hypot(a.vx, a.vz)
    const forward = active ? (a.vx * x + a.vz * z) / tangent : 0
    const lateral = active ? (a.vx * z - a.vz * x) / tangent : 0
    const half = (span * strideLength) / 2
    const u = clamp((progress - span) / (TAU - span), 0, 1)
    const swing = active ? Math.sin(Math.PI * u) : 0
    const d = contact
      ? half - strideLength * progress
      : active
        ? (2 * flight(u) - 1) * half - 0.116 * Math.sin(u * TAU)
        : 0
    const across = this.side * (active ? 0.122 : 0.154 + 0.029 * raised) + d * lateral
    const along = d * forward + (active ? 0 : this.side * (0.082 - 0.235 * raised))
    const targetX = a.x + (x * along + z * across) * scale
    const targetZ = a.z + (z * along - x * across) * scale
    const distance = Math.hypot(this.ankle.x - a.x, this.ankle.z - a.z)
    if (!contact || !this.grounded || progress < this.lastCycle || distance > 0.47 * scale) {
      const blend = distance > scale || contact ? 1 : active ? 0.76 : 0.38
      this.ankle.x += (targetX - this.ankle.x) * blend
      this.ankle.z += (targetZ - this.ankle.z) * blend
      this.ankle.y = scale * (0.103 + 0.267 * swing ** 1.6)
      this.yaw = a.yaw + this.side * 0.105 + lateral * 0.65
      this.angle = 0.63 * swing * Math.cos(Math.PI * u) * forward
    }
    if (!active && !this.rest) this.ankle.y = 0.103 * scale
    this.grounded = contact
    this.lastCycle = progress
    this.rest = !active
  }

  position(alpha: number) {
    if (Vector3.DistanceSquared(this.last, this.ankle) > 0.25) return this.ankle
    return Vector3.LerpToRef(this.last, this.ankle, alpha, this.visual)
  }
}

export class Footwork {
  readonly boots = [new Boot(-1), new Boot(1)]
  phase = 0
  constructor(private actor: Actor) {
    this.update(actor.scale, 0)
  }
  update(scale: number, raised: number) {
    const a = this.actor
    this.phase = a.hp ? this.phase + STEP * STEP_RATE * strideSpeed(a) : 0
    for (const boot of this.boots) boot.advance(a, this.phase, scale, raised)
  }
}

export function reachable(from: Vector3, goal: Vector3, span: number) {
  const v = goal.subtract(from)
  const d = v.length()
  return d <= span ? goal : from.add(v.scale(span / d))
}

// Analytical two-link solution. Project the elbow/knee pole on the bend plane.
export function hinge(from: Vector3, to: Vector3, pole: Vector3, upper: number, lower: number) {
  const axis = to.subtract(from)
  const distance = Math.max(0.0001, axis.length())
  axis.scaleInPlace(1 / distance)
  const span = clamp(distance, Math.abs(upper - lower) + 0.001, upper + lower - 0.00001)
  const along = (upper * upper - lower * lower + span * span) / (2 * span)
  const radius = Math.sqrt(Math.max(0, upper * upper - along * along))
  const bend = pole.subtract(axis.scale(Vector3.Dot(axis, pole)))
  if (bend.lengthSquared() < 1e-7)
    Vector3.CrossToRef(axis, Math.abs(axis.y) > 0.98 ? Vector3.Right() : Vector3.Up(), bend)
  return from.add(axis.scale(along)).addInPlace(bend.normalize().scaleInPlace(radius))
}
