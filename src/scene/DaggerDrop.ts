import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { GRAVITY } from '../config/balance'
import { moveCircle } from '../core/collision'
import { clamp } from '../core/math'
import type { Actor, Maze } from '../core/types'

/** A released dagger retains its length. Both the guard and the tip must
 * clear a wall, even as the blade twists into the first stone contact. */
export class DaggerDrop {
  readonly grip = new Vector3()
  readonly axis = new Vector3()
  readonly contact: number
  readonly released: number
  private readonly origin: Vector3
  private readonly initial: Vector3
  private readonly resting: Vector3
  private readonly vx: number
  private readonly vz: number

  constructor(held: Vector3, blade: Vector3, yaw: number, side: number, releasing: number, vx: number, vz: number) {
    this.origin = held.clone()
    this.initial = blade.clone()
    this.released = releasing
    this.contact = side > 0 ? .39 : .43
    const heading = yaw + (side > 0 ? .91 : -1.17)
    this.resting = new Vector3(Math.sin(heading), 0, Math.cos(heading))
    this.vx = .91 * this.resting.x + .61 * clamp(vx, -1, 1)
    this.vz = .91 * this.resting.z + .61 * clamp(vz, -1, 1)
  }

  sample(age: number, a: Actor, maze?: Maze) {
    const duration = this.contact - this.released
    const t = clamp(age - this.released, 0, duration)
    const f = t / duration
    const floor = .026
    const speed = (floor - this.origin.y + .5 * GRAVITY * duration * duration) / duration
    const after = Math.max(0, age - this.contact)
    const bounce = .13 * (GRAVITY * duration - speed)
    const rise = Math.max(0, after * (bounce - .5 * GRAVITY * after))
    const travel = t + .048 * (1 - Math.exp(-after * 12))
    const { grip, axis } = this
    Vector3.LerpToRef(this.initial, this.resting, f * f * (3 - 2 * f), axis)
    axis.y += rise * 2.2
    axis.normalize()
    grip.set(
      this.origin.x + travel * this.vx,
      this.origin.y + t * (speed - .5 * GRAVITY * t) + rise,
      this.origin.z + travel * this.vz,
    )
    grip.y = Math.max(grip.y, floor + Math.max(.11 * axis.y, -.45 * axis.y))
    if (maze) {
      for (const distance of [-.11, .055, .45]) {
        const x = grip.x + axis.x * distance
        const z = grip.z + axis.z * distance
        const radius = distance === .055 ? .085 : .035
        const safe = moveCircle(maze, a, { x: x - a.x, z: z - a.z }, radius)
        grip.x += safe.x - x
        grip.z += safe.z - z
      }
    }
    return this
  }
}
