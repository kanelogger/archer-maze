import { hasLineOfSight } from '../core/collision'
import { clamp, distanceSq } from '../core/math'
import { wetnessAt } from '../core/StoneSurface'
import type { Actor, Maze, Vec2 } from '../core/types'

interface Mark extends Vec2 {
  born: number
  dx: number
  dz: number
  strength: number
  water: number
  side: number
}

const capacity = 16
const duration = 7

/** Age in simulation seconds. The latest contacts drive both short waves
 * and long-lived sole impressions. Nothing advances during a pause. */
export class WetTracks {
  readonly sites = new Array<number>(capacity * 4).fill(0)
  readonly state = new Array<number>(capacity * 4).fill(0)
  private readonly contacts: Mark[] = []
  private readonly soles = new Float32Array(16)
  private readonly last = new Float64Array(16).fill(-10)

  constructor(private readonly maze: Maze) {}

  clear() {
    this.soles.fill(0)
    this.last.fill(-10)
    this.contacts.length = 0
  }

  reset(id: number) {
    this.soles.fill(0, id * 2, id * 2 + 2)
    this.last.fill(-10, id * 2, id * 2 + 2)
  }

  step(time: number, wet: number, player: Actor, id: number, boot: Vec2, yaw: number, scale: number, side: number) {
    const foot = 2 * id + Number(side > 0)
    const elapsed = time - this.last[foot]
    if (elapsed < .1) return
    this.last[foot] = time
    const pool = wetnessAt(boot.x, boot.z, wet)
    // A leather sole carries water out of the puddle, shedding some on
    // every stride. Dry boots leave no painted trail on a dry slab.
    const water = Math.max(pool, this.soles[foot] * .73 * Math.exp(-elapsed * .3))
    this.soles[foot] = water
    if (water < .06 || (id && (distanceSq(player, boot) > 225 || !hasLineOfSight(this.maze, player, boot)))) return
    const sn = Math.sin(yaw), cs = Math.cos(yaw)
    this.add({
      x: boot.x + .045 * sn * scale, z: boot.z + .045 * cs * scale, born: time,
      dx: sn / scale, dz: cs / scale, strength: pool * (.75 + .25 * scale), water, side,
    })
  }

  strike(time: number, wet: number, point: Vec2, energy: number) {
    const pool = wetnessAt(point.x, point.z, wet)
    if (pool < .15) return
    this.add({
      x: point.x, z: point.z, born: time, dx: 0, dz: 1,
      strength: pool * clamp(energy, .3, 1.6), water: 0, side: 0,
    })
  }

  private add(mark: Mark) {
    if (this.contacts.length === 96) this.contacts.shift()
    this.contacts.push(mark)
  }

  pack(time: number, eye: Vec2) {
    while (this.contacts.length && time - this.contacts[0].born >= duration) this.contacts.shift()
    let count = 0
    for (let i = this.contacts.length - 1; i >= 0 && count < capacity; i--) {
      const m = this.contacts[i]
      const age = time - m.born
      if (age < 0 || (m.side === 0 && age > 1.35)) continue
      const d2 = distanceSq(eye, m)
      if (d2 > 144) continue
      const k = count++ * 4
      this.sites[k] = m.x
      this.sites[k + 1] = m.z
      this.sites[k + 2] = m.dx
      this.sites[k + 3] = m.dz
      this.state[k] = age
      this.state[k + 1] = m.strength
      this.state[k + 2] = m.water
      this.state[k + 3] = m.side
    }
    return count
  }
}
