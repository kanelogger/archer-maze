import { STEP } from '../config/balance'
import { moveCircle } from './collision'
import { stepAge, stepTicks, strideAt } from './Footing'
import type { Actor, GameEvent, Maze, Vec2 } from './types'

export const wallGrace = 7
export const maxKickTicks = 10
const sideThreshold = .54

/**
 * A normal jump from the ground can turn the unspent part of a dash.
 * A jump pressed soon before impact is still ascending when it reaches
 * stone. A late jump needs the same wall and enough unused travel.
 * Nothing here changes the vertical impulse or the cooldown.
 */
export class WallStep {
  private jumped = -100
  private x = 0
  private z = 0
  private nx = 0
  private nz = 0
  private credit = 0
  private spent = false

  afterMove(maze: Maze, p: Actor, move: Vec2, jumped: boolean): GameEvent | undefined {
    const tick = stepAge(p)
    if (tick >= stepTicks + wallGrace || tick < 0) return
    if (tick === 0) {
      this.spent = false
      this.jumped = -100
      this.credit = 0
    }
    if (p.stagger) this.credit = 0
    if (this.spent || !p.hp || p.stagger) return
    if (jumped && tick > 0) {
      this.jumped = tick
      this.x = move.x
      this.z = move.z
    }

    // Read the actual wall rejection before actor separation. A glancing
    // slide retains its original trajectory. Neither other bodies nor
    // an impact impulse can be mistaken for a wall.
    const moved = Math.hypot(p.vx, p.vz) * STEP
    if (tick < stepTicks) {
      const stride = strideAt(tick)
      if (moved >= .34 * stride) {
        this.credit = 0
        return
      }
      const x = Math.sin(p.stepYaw!) * stride - p.vx * STEP
      const z = Math.cos(p.stepYaw!) * stride - p.vz * STEP
      const gap = Math.hypot(x, z)
      this.nx = x / gap
      this.nz = z / gap
      this.credit += stride - moved
    } else {
      // Regular walking has resumed. Deduct it, and drop the turn on
      // leaving stone, even if another wall is touched a moment later.
      this.credit -= moved
      if (this.credit <= 0) return
      const probe = moveCircle(maze, p, {x: .09 * this.nx, z: .09 * this.nz}, p.radius)
      if ((probe.x-p.x) * this.nx + (probe.z-p.z) * this.nz > .026) {
        this.credit = 0
        return
      }
    }
    if (tick - this.jumped > wallGrace) return

    // Prefer live direction changes. A brief tap on the jump frame is
    // also valid. The prober must find room on the chosen side.
    const tx = this.nz, tz = -this.nx
    const held = move.x * tx + move.z * tz
    const side = Math.abs(held) >= sideThreshold ? held : this.x * tx + this.z * tz
    if (Math.abs(side) < sideThreshold) return
    const dx = tx * Math.sign(side), dz = tz * Math.sign(side)
    const target = moveCircle(maze, p, {x: .42 * dx, z: .42 * dz}, p.radius)
    if ((target.x-p.x) * dx + (target.z-p.z) * dz < .3) return

    // Only restore whole fixed steps covered by actual lost travel.
    // A fifth of that loss stays in friction. Last-frame grazing contact
    // alone cannot create a continuation after the dash has already ended.
    const phase = Math.min(tick, stepTicks - 1)
    let skip = 0, cost = 0
    while (skip < Math.min(maxKickTicks, phase - 1)) {
      cost += strideAt(phase - skip)
      if (cost > this.credit * .8) break
      skip++
    }
    if (phase + 1 - skip >= stepTicks) return
    p.stepDelay = tick - phase + skip
    p.stepYaw = Math.atan2(dx, dz)
    this.spent = true
    return {
      type: 'kick', actor: p.id, x: p.x, y: p.y, z: p.z, yaw: p.stepYaw,
      hit: { x: p.x + this.nx * p.radius, y: p.y + .26 * p.scale, z: p.z + this.nz * p.radius },
    }
  }
}
