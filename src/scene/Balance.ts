import { SPEEDS, STEP } from '../config/balance'
import { clamp } from '../core/math'
import type { Actor } from '../core/types'
import type { Footwork } from './Footwork'

const neutral = { x: 0, z: 0, dip: 0, twist: 0 }
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))

/**
 * A fixed-step upper body follows the legs. Changes of velocity excite a
 * short damped displacement in world space so that a turn of the camera
 * cannot rotate the momentum left by the preceding step. The player keeps
 * immediate control of the heading, shot and collision capsule.
 */
export class Balance {
  private readonly previous = { ...neutral }
  private readonly current = { ...neutral }
  private readonly visual = { ...neutral }
  private x = 0
  private z = 0
  private vx = 0
  private vz = 0
  private yaw = 0
  private impulseX = 0
  private impulseZ = 0
  private pressure = 0
  private bank = 0
  private tracking = false

  update(a: Actor, walk: Footwork) {
    const reset = !this.tracking || !a.hp || Math.hypot(a.x - this.x, a.z - this.z) > a.scale * 0.5
    this.tracking = a.hp > 0
    this.x = a.x
    this.z = a.z
    const dx = (this.vx - a.vx) / SPEEDS[0]
    const dz = (this.vz - a.vz) / SPEEDS[0]
    const braking = (dx * this.vx + dz * this.vz) / Math.max(SPEEDS[0], Math.hypot(this.vx, this.vz))
    const yawStep = wrap(this.yaw - a.yaw)
    this.vx = a.vx
    this.vz = a.vz
    this.yaw = a.yaw
    if (reset) {
      this.impulseX = this.impulseZ = this.pressure = this.bank = 0
      Object.assign(this.previous, neutral)
      Object.assign(this.current, neutral)
      return
    }

    const pose = this.current
    Object.assign(this.previous, pose)
    const relax = Math.exp(-14 * STEP)
    this.impulseX = (this.impulseX + dx) * relax
    this.impulseZ = (this.impulseZ + dz) * relax
    this.pressure = Math.max(this.pressure * relax, clamp(braking, 0, 1.4))
    pose.x += 0.36 * (clamp(this.impulseX, -1.32, 1.32) - pose.x)
    pose.z += 0.36 * (clamp(this.impulseZ, -1.32, 1.32) - pose.z)
    pose.dip += 0.43 * (this.pressure - pose.dip)

    // With no running momentum, derive pelvis orientation from the two
    // planted/swinging soles. Looking around no longer spins the waist
    // and both legs as a single rigid object.
    this.bank = clamp((this.bank + yawStep) * relax, -0.68, 0.68)
    const [left, right] = walk.boots
    const facing = left.yaw + 0.5 * wrap(right.yaw - left.yaw)
    const feet = clamp(wrap(facing - a.yaw), -1.15, 1.15)
    const speed = clamp(Math.hypot(a.vx, a.vz) / 2, 0, 1)
    pose.twist += 0.55 * (feet * (1 - speed) + this.bank * speed - pose.twist)
  }

  sample(alpha: number) {
    const a = this.previous, b = this.current, v = this.visual
    v.x = a.x + (b.x - a.x) * alpha
    v.z = a.z + (b.z - a.z) * alpha
    v.dip = a.dip + (b.dip - a.dip) * alpha
    v.twist = a.twist + (b.twist - a.twist) * alpha
    return v
  }
}
