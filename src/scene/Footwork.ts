import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { SPEEDS, STEP } from '../config/balance'
import { moveCircle } from '../core/collision'
import { cadence } from '../core/gait'
import { clamp } from '../core/math'
import type { Actor, Maze } from '../core/types'

export const MAX_STRIDE_SCALE = 2
export const STILL_HANDS = { stride: 0, moving: 0, lateral: 0, depth: 0 }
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
  private previousYaw = 0
  private previousAngle = 0
  private lastCycle = 0
  constructor(readonly side: number) {}

  advance(a: Actor, phase: number, scale: number, raised: number, strideLength: number, maze?: Maze) {
    this.last.copyFrom(this.ankle)
    this.previousYaw = this.yaw
    this.previousAngle = this.angle
    if (!a.hp) {
      // Preserve the last step for the transition into the fall.
      this.grounded = false
      return
    }
    const tangent = Math.hypot(a.vx, a.vz)
    const speed = tangent / SPEEDS[0],
      active = speed > 0.06
    const x = Math.sin(a.yaw),
      z = Math.cos(a.yaw)
    const progress = (phase + TAU + (this.side === 1 ? 0 : Math.PI) - Math.PI / 2) % TAU
    const stance = 0.656 + 0.21 * clamp(speed - 1, 0, 0.6)
    const span = active ? clamp(stance / strideLength, 0.68, Math.PI * 0.91) : 0
    const contact = active && progress <= span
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
    // Stagger the feet when strafing so that the shins can pass one another.
    const along = d * forward + this.side * (active ? 0.105 * Math.abs(lateral) : 0.082 - 0.235 * raised)
    const targetX = a.x + (x * along + z * across) * scale
    const targetZ = a.z + (z * along - x * across) * scale
    const distance = Math.hypot(this.ankle.x - a.x, this.ankle.z - a.z)
    const overreach = distance > 0.51 * scale
    const plant = contact && !overreach
    if (!plant || !this.grounded || progress < this.lastCycle) {
      // A sudden reversal must lift a planted heel, not move it directly
      // from one end of a stride to the other in one simulation tick.
      const snap = distance > scale
      const dx = targetX - this.ankle.x
      const dz = targetZ - this.ankle.z
      const maxTravel = 0.215 * scale + 0.76 * STEP * tangent
      const catchUp = plant ? 1 : active ? 0.76 : 0.38
      const blend = snap ? 1 : Math.min(catchUp, maxTravel / Math.max(0.001, Math.hypot(dx, dz)))
      this.ankle.x += dx * blend
      this.ankle.z += dz * blend
      const y = scale * (0.103 + 0.267 * swing ** 1.6)
      this.ankle.y += snap ? y - this.ankle.y : clamp(y - this.ankle.y, -0.078 * scale, 0.078 * scale)
      const turn = a.yaw + this.side * 0.105 + lateral * 0.65 - this.yaw
      this.yaw += snap ? turn : clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -0.6, 0.6)
      const tilt = 0.63 * swing * Math.cos(Math.PI * u) * forward
      this.angle += snap ? tilt - this.angle : clamp(tilt - this.angle, -0.18, 0.18)
      if (snap) {
        this.previousAngle = this.angle
        this.previousYaw = this.yaw
      }
      const heelX = this.ankle.x - a.x
      const heelZ = this.ankle.z - a.z
      const radius = 0.2 * scale
      if (maze && heelX * heelX + heelZ * heelZ > (a.radius - radius) ** 2) {
        const safe = moveCircle(maze, a, { x: heelX, z: heelZ }, radius)
        this.ankle.x = safe.x
        this.ankle.z = safe.z
      }
      this.grounded = plant && blend === 1 && this.ankle.y < scale * 0.11
    }
    this.lastCycle = progress
  }

  position(alpha: number) {
    if (Vector3.DistanceSquared(this.last, this.ankle) > 0.25) return this.ankle
    return Vector3.LerpToRef(this.last, this.ankle, alpha, this.visual)
  }

  heading(alpha: number) {
    return this.previousYaw + (this.yaw - this.previousYaw) * alpha
  }

  pitch(alpha: number) {
    return this.previousAngle + (this.angle - this.previousAngle) * alpha
  }
}

export class Footwork {
  readonly boots = [new Boot(-1), new Boot(1)]
  phase = 0
  private previous = 0
  constructor(
    private actor: Actor,
    private readonly maze?: Maze,
  ) {
    this.update(actor.scale, 0)
  }

  phaseAt(alpha: number) {
    return this.previous + (this.phase - this.previous) * alpha
  }

  update(scale: number, raised: number) {
    const a = this.actor
    const speed = strideSpeed(a)
    const rate = cadence(speed)
    this.previous = a.hp ? this.phase : 0
    this.phase = this.previous + STEP * rate
    const strideLength = rate ? (SPEEDS[0] * speed) / (rate * scale) : 0
    for (const boot of this.boots) boot.advance(a, this.phase, scale, raised, strideLength, this.maze)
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
