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
const SOLE = 0.103
const TOE_OUT = 0.105
const flight = (t: number) => t * t * (3 - 2 * t)
const turn = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))

/** The ankle is measured in world space. Only a new plant emits a contact,
 * never a spawn or a second presentation of the same simulation step. */
export class Boot {
  readonly ankle = new Vector3()
  private readonly last = new Vector3()
  private readonly visual = new Vector3()
  readonly rest = new Vector3()
  grounded = false
  landed = false
  pivoted = false
  angle = 0
  yaw = 0
  private previousYaw = 0
  private previousAngle = 0
  private lastCycle = 0
  private pending = false
  constructor(readonly side: number) {}

  begin() {
    this.last.copyFrom(this.ankle)
    this.previousYaw = this.yaw
    this.previousAngle = this.angle
    this.landed = this.pivoted = false
  }

  private constrain(a: Actor, scale: number, maze?: Maze) {
    if (!maze) return
    const x = this.ankle.x - a.x
    const z = this.ankle.z - a.z
    const radius = 0.2 * scale
    if (x * x + z * z <= (a.radius - radius) ** 2) return
    const safe = moveCircle(maze, a, { x, z }, radius)
    this.ankle.x = safe.x
    this.ankle.z = safe.z
  }

  sidestep(a: Actor, scale: number, x: number, z: number, maze?: Maze) {
    this.ankle.x += x
    this.ankle.z += z
    this.constrain(a, scale, maze)
  }

  setRest(a: Actor, scale: number, raised: number, yaw: number) {
    const x = Math.sin(yaw), z = Math.cos(yaw)
    const across = this.side * (0.154 + 0.029 * raised)
    const along = this.side * (0.082 - 0.235 * raised)
    this.rest.set(
      a.x + (x * along + z * across) * scale,
      SOLE * scale,
      a.z + (z * along - x * across) * scale,
    )
  }

  place(a: Actor, scale: number, raised: number, maze?: Maze) {
    this.setRest(a, scale, raised, a.yaw)
    this.ankle.copyFrom(this.rest)
    this.constrain(a, scale, maze)
    this.yaw = a.yaw + this.side * TOE_OUT
    this.angle = 0
    this.grounded = true
    this.lastCycle = 0
    this.pending = false
    this.begin()
  }

  settle(scale: number) {
    // The supporting sole never translates across stone during a pivot.
    const y = SOLE * scale
    this.ankle.y += clamp(y - this.ankle.y, -0.078 * scale, 0.078 * scale)
    this.angle += clamp(-this.angle, -0.18, 0.18)
    this.grounded = this.ankle.y <= y + 0.001
    this.pending = false
  }

  pivot(a: Actor, scale: number, start: Vector3, yaw: number, delta: number, u: number, maze?: Maze) {
    const t = flight(u)
    const arc = Math.sin(Math.PI * u)
    this.rest.y = SOLE * scale
    Vector3.LerpToRef(start, this.rest, t, this.ankle)
    this.ankle.y += arc * arc * (0.065 + 0.032 * Math.abs(delta)) * scale
    this.ankle.y = clamp(this.ankle.y, this.last.y - 0.078 * scale, this.last.y + 0.078 * scale)
    this.yaw = yaw + delta * t
    this.angle += clamp(-0.16 * arc - this.angle, -0.18, 0.18)
    this.constrain(a, scale, maze)
    // A stop can begin near the apex of a running stride. Wait for the
    // sole to finish descending before advertising the next contact.
    this.grounded = this.landed = this.pivoted = u === 1 && this.ankle.y <= SOLE * scale + 1e-6
    this.pending = false
  }

  run(a: Actor, phase: number, scale: number, speed: number, strideLength: number, maze?: Maze) {
    const x = Math.sin(a.yaw), z = Math.cos(a.yaw)
    const progress = (phase + TAU + (this.side === 1 ? 0 : Math.PI) - Math.PI / 2) % TAU
    const stance = 0.656 + 0.21 * clamp(speed - 1, 0, 0.6)
    const span = clamp(stance / strideLength, 0.68, Math.PI * 0.91)
    const contact = progress <= span
    const tangent = speed < MAX_STRIDE_SCALE ? speed * SPEEDS[0] : Math.hypot(a.vx, a.vz)
    const forward = (a.vx * x + a.vz * z) / tangent
    const lateral = (a.vx * z - a.vz * x) / tangent
    const half = (span * strideLength) / 2
    const u = clamp((progress - span) / (TAU - span), 0, 1)
    const swing = Math.sin(Math.PI * u)
    const d = contact ? half - strideLength * progress : (2 * flight(u) - 1) * half - 0.116 * Math.sin(u * TAU)
    const across = this.side * 0.122 + d * lateral
    // Stagger the feet when strafing so that the shins can pass one another.
    const along = d * forward - this.side * 0.105 * lateral
    const targetX = a.x + (x * along + z * across) * scale
    const targetZ = a.z + (z * along - x * across) * scale
    const distance = Math.hypot(this.ankle.x - a.x, this.ankle.z - a.z)
    const plant = contact && distance <= 0.51 * scale
    const fresh = progress < this.lastCycle
    if (fresh) this.pending = !this.grounded
    if (!contact) this.pending = false
    if (!plant || !this.grounded) {
      const dx = targetX - this.ankle.x
      const dz = targetZ - this.ankle.z
      const maxTravel = 0.205 * scale + 0.76 * STEP * tangent
      const blend = Math.min(plant ? 1 : 0.76, maxTravel / Math.max(0.001, Math.hypot(dx, dz)))
      this.ankle.x += dx * blend
      this.ankle.z += dz * blend
      const y = scale * (SOLE + 0.267 * swing ** 1.6)
      this.ankle.y += clamp(y - this.ankle.y, -0.078 * scale, 0.078 * scale)
      const direction = a.yaw + this.side * TOE_OUT + lateral * 0.65
      this.yaw += clamp(turn(direction - this.yaw), -0.6, 0.6)
      const tilt = 0.63 * swing * Math.cos(Math.PI * u) * forward
      this.angle += clamp(tilt - this.angle, -0.18, 0.18)
      this.constrain(a, scale, maze)
      this.grounded = plant && blend === 1 && this.ankle.y <= SOLE * scale + 1e-6
      if (this.pending && this.grounded) {
        this.landed = true
        this.pending = false
      }
    } else this.ankle.y = SOLE * scale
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
  private planted = false
  private lastX = 0
  private lastZ = 0
  private lastYaw = 0
  private shifting?: Boot
  private readonly departure = new Vector3()
  private stepYaw = 0
  private stepTurn = 0
  private ticks = 0
  private duration = 0
  private previousWeight = 0
  private weight = 0

  constructor(
    private actor: Actor,
    private readonly maze?: Maze,
  ) {
    this.update(actor.scale, 0)
  }

  phaseAt(alpha: number) {
    return this.previous + (this.phase - this.previous) * alpha
  }

  supportAt(alpha: number) {
    return this.previousWeight + (this.weight - this.previousWeight) * alpha
  }

  private stand(a: Actor, scale: number, raised: number, angularStep: number) {
    // A small aim correction twists the waist. Only a large change of
    // heading or stance asks for a new foot placement, one boot at a time.
    if (!this.shifting) {
      let need = 1
      for (const boot of this.boots) {
        boot.setRest(a, scale, raised, a.yaw)
        const error = turn(a.yaw + TOE_OUT * boot.side - boot.yaw)
        const distance = Math.hypot(boot.rest.x - boot.ankle.x, boot.rest.z - boot.ankle.z)
        const lead = boot.side * error > 0 ? 1.02 : 1
        const urgency = Math.max(Math.abs(error) / 0.41, distance / (0.103 * scale)) * lead
        if (urgency <= need) continue
        need = urgency
        this.shifting = boot
        // Lead a sustained pan by a few ticks so the foot lands under the
        // travelling hip. A mouse flick cannot wind one knee through 180°.
        this.stepTurn = clamp(error + clamp(angularStep * 3, -0.35, 0.35), -1.48, 1.48)
      }
      if (this.shifting) {
        const foot = this.shifting
        this.departure.copyFrom(foot.ankle)
        this.stepYaw = foot.yaw
        foot.setRest(a, scale, raised, foot.yaw + this.stepTurn - TOE_OUT * foot.side)
        this.duration = Math.abs(this.stepTurn) > 1.2 ? 5 : Math.abs(this.stepTurn) > 0.8 ? 7 : 9
        this.ticks = 0
      }
    }
    for (const boot of this.boots) {
      if (boot !== this.shifting) {
        boot.settle(scale)
        continue
      }
      const u = Math.min(1, ++this.ticks / this.duration)
      this.weight = -boot.side * Math.sin(Math.PI * u)
      boot.pivot(a, scale, this.departure, this.stepYaw, this.stepTurn, u, this.maze)
      if (boot.grounded) this.shifting = undefined
    }
  }

  private clearSoles(a: Actor, scale: number) {
    const [left, right] = this.boots
    const width = 0.18 * scale
    if (Vector3.DistanceSquared(left.ankle, right.ankle) >= width * width) return
    const movingLeft = !left.grounded || left.landed
    const movingRight = !right.grounded || right.landed
    if (!movingLeft && !movingRight) return
    const x = right.ankle.x - left.ankle.x
    const y = right.ankle.y - left.ankle.y
    const z = right.ankle.z - left.ankle.z
    const separation = Math.hypot(x, z)
    const distance = Math.sqrt(width * width - y * y) - separation
    const share = movingLeft && movingRight ? 0.5 : 1
    const dx = (separation > 1e-5 ? x / separation : Math.cos(a.yaw)) * distance * share
    const dz = (separation > 1e-5 ? z / separation : -Math.sin(a.yaw)) * distance * share
    if (movingLeft) left.sidestep(a, scale, -dx, -dz, this.maze)
    if (movingRight) right.sidestep(a, scale, dx, dz, this.maze)
  }

  update(scale: number, raised: number) {
    const a = this.actor
    const speed = strideSpeed(a)
    const rate = cadence(speed)
    this.previous = a.hp ? this.phase : 0
    this.phase = this.previous + STEP * rate
    this.previousWeight = this.weight
    this.weight = 0
    const relocate = !this.planted || Math.hypot(a.x - this.lastX, a.z - this.lastZ) > 0.5 * scale
    const angularStep = turn(a.yaw - this.lastYaw)
    this.lastX = a.x
    this.lastZ = a.z
    this.lastYaw = a.yaw
    this.planted = !!a.hp
    if (!a.hp || relocate) {
      this.shifting = undefined
      this.previousWeight = 0
      for (const boot of this.boots) {
        // Keep the last step for the fall, place both feet on respawn.
        if (a.hp) boot.place(a, scale, raised, this.maze)
        else {
          boot.begin()
          boot.grounded = false
        }
      }
      return
    }
    for (const boot of this.boots) boot.begin()
    if (speed <= 0.06) {
      this.stand(a, scale, raised > 0.5 ? 1 : 0, angularStep)
    } else {
      this.shifting = undefined
      const strideLength = (SPEEDS[0] * speed) / (rate * scale)
      for (const boot of this.boots) boot.run(a, this.phase, scale, speed, strideLength, this.maze)
    }
    this.clearSoles(a, scale)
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

/** Turn the two bend planes apart if the knees meet during a crossover.
 * Only change the poles. A direct shove would stretch both leg segments. */
export function clearKnees(thighs: Vector3[], knees: Vector3[], ankles: Vector3[], scale: number) {
  const width = 0.156 * scale
  if (Vector3.DistanceSquared(knees[0], knees[1]) >= width * width) return
  for (let pass = 0; pass < 3; pass++) {
    const separation = knees[1].subtract(knees[0])
    const gap = separation.length()
    if (gap >= width - 0.001) break
    if (gap < 1e-6) thighs[1].subtractToRef(thighs[0], separation)
    separation.normalize().scaleInPlace((width - gap) * 0.85)
    for (let i = 0; i < 2; i++) {
      const pole = knees[i].subtract(thighs[i])
      if (i) pole.addInPlace(separation)
      else pole.subtractInPlace(separation)
      knees[i] = hinge(thighs[i], ankles[i], pole, 0.445 * scale, 0.429 * scale)
    }
  }
}
