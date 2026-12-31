import { SPEEDS, STEP } from '../config/balance'
import { stepIndex, stepLength, stepTicks } from '../core/Footing'
import { clamp } from '../core/math'
import type { Actor } from '../core/types'
import type { Footwork } from './Footwork'

const loose = { torso: 0, skull: 0, glove: 0, coil: 0 }
const neutral = { ...loose, x: 0, z: 0, dip: 0, twist: 0, roll: 0, swing: 0, evade: 0, check: 0, dx: 0, dz: 0 }
const averageStepSpeed = stepLength / (stepTicks * STEP)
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
  private settling = 0
  private readonly rate = { ...loose }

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
      this.settling = 0
      Object.assign(this.rate, loose)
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
    const travel = Math.hypot(a.vx, a.vz)
    const speed = clamp(travel / 2, 0, 1)
    pose.twist += 0.55 * (feet * (1 - speed) + this.bank * speed - pose.twist)
    // Bank into a change in the direction of travel. Rotating the camera
    // while standing, or sliding sideways on a straight line, is not a turn.
    const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw)
    const sideways = dz * sn - dx * cs
    const forward = (a.vz * cs + a.vx * sn) / SPEEDS[0]
    const bank = clamp(sideways * 5, -.92, .92) * speed
    pose.roll += .24 * (bank - pose.roll)
    // The hand trails the opposite thigh, then travels through on braking.
    // Carry the last swing through a stop without winding up a new step.
    const target = -Math.sin(walk.phase + .29) * clamp(forward, -1.4, 1.4)
    pose.swing += (speed > .1 ? .44 : .21) * (target - pose.swing)

    // The shoulders drive into the step, then recoil as the heel catches.
    // Wall contact can shorten the stroke. Only real horizontal momentum
    // excites this response, never the remainder of the cooldown.
    const tick = stepIndex(a)
    if (tick >= 0 && travel > 1.3) {
      const gain = Math.min(1, travel / averageStepSpeed)
      const force = (.58 + .42 * gain) * Math.min(1, (tick + 1) / 3)
      const turn = tick === 0 ? 1 : .72
      pose.dx += turn * (a.vx / travel - pose.dx)
      pose.dz += turn * (a.vz / travel - pose.dz)
      pose.evade = Math.max(force, pose.evade * .88)
    } else {
      pose.evade *= .71
      if (pose.evade < .005) pose.evade = 0
    }
    const abrupt = Math.max(0, braking) * this.previous.evade
    const finish = tick < 0 ? 0 : Math.max(0, (tick + 5 - stepTicks) / 4) * pose.evade
    pose.check = Math.max(pose.check * .74, clamp(Math.max(abrupt * .67, finish), 0, 1))

    if (pose.evade) this.settling = 36
    else if (!this.settling) return
    else if (--this.settling === 0) {
      Object.assign(pose, loose)
      Object.assign(this.rate, loose)
      return
    }
    const stop = a.y ? 0 : pose.check
    const drive = pose.evade * (1 - .12 * stop)
    // Pass the load from the hips to the shoulders, neck and finally
    // the hands. Integrate in fixed 60 Hz ticks. Keep angular velocity
    // across a change in direction so a stopped wrist swings through.
    const rate = this.rate
    rate.torso = .59 * rate.torso + .162 * (drive - pose.torso)
    pose.torso += rate.torso
    rate.skull = .52 * rate.skull + .234 * (pose.torso - pose.skull)
    pose.skull += rate.skull
    const arm = .15 * drive + .85 * pose.torso - pose.glove
    rate.glove = arm < 0 ? .724 * rate.glove + .054 * arm : .68 * rate.glove + .109 * arm
    pose.glove += rate.glove
    // Only a real deceleration on the ground can drive the catch.
    const load = a.y ? 0 : Math.min(1, .54 * stop + 1.16 * abrupt)
    rate.coil = .64 * rate.coil + .111 * (load - pose.coil)
    pose.coil += rate.coil
  }

  sample(alpha: number) {
    const a = this.previous, b = this.current, v = this.visual
    v.x = a.x + (b.x - a.x) * alpha
    v.z = a.z + (b.z - a.z) * alpha
    v.dip = a.dip + (b.dip - a.dip) * alpha
    v.twist = a.twist + (b.twist - a.twist) * alpha
    v.roll = a.roll + (b.roll - a.roll) * alpha
    v.swing = a.swing + (b.swing - a.swing) * alpha
    v.evade = a.evade + (b.evade - a.evade) * alpha
    v.check = a.check + (b.check - a.check) * alpha
    v.torso = a.torso + (b.torso - a.torso) * alpha
    v.skull = a.skull + (b.skull - a.skull) * alpha
    v.glove = a.glove + (b.glove - a.glove) * alpha
    v.coil = a.coil + (b.coil - a.coil) * alpha
    v.dx = a.dx + (b.dx - a.dx) * alpha
    v.dz = a.dz + (b.dz - a.dz) * alpha
    return v
  }
}
