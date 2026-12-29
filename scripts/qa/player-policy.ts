// One local-player policy for both the command runner and the browser.
// Read the same static map and 22 m unobstructed contacts as the minimap.
// A decision carries only copied observations, never live targets.
import { visible } from '../../src/ai/pathfinding'
import { isHealing, MAX_CHARGE, STEP } from '../../src/config/balance'
import { clamp, distance, rng } from '../../src/core/math'
import { cell, center, neighbors } from '../../src/core/maze'
import type { GameSimulation } from '../../src/core/GameSimulation'
import type { Command, Vec2 } from '../../src/core/types'
import { cameraPose } from '../../src/scene/ShoulderCamera'

const inputScale = 0.0027 // default Controls sensitivity
const angle = (r: number) => Math.atan2(Math.sin(r), Math.cos(r))
const bearing = (from: Vec2, to: Vec2) => Math.atan2(to.x - from.x, to.z - from.z)
const sample = (v: number) => Math.round(v * 10) / 10
export const policy = { sampleTicks: 7, delayTicks: 10, yawRate: 6, errorDegrees: 4 }

type Target = Vec2 & { id: number; tick: number }
type Mode = 'roam' | 'collect' | 'chase' | 'strafe' | 'retreat' | 'lastSeen'
interface Plan {
  tick: number
  mode: Mode
  waypoint: Vec2
  focus?: Vec2
  yawError: number
  pitchError: number
}

export class PlayerPolicy {
  private readonly random: () => number
  private readonly visits = new Map<number, number>()
  private pending: Plan[] = []
  private active?: Plan
  private seen?: Target
  private nextSample = 0
  private held = false
  private arm = Infinity
  readonly counts = { roam: 0, collect: 0, chase: 0, strafe: 0, retreat: 0, lastSeen: 0 }
  breaks = 0

  constructor(seed: number, private readonly advanced = false) {
    this.random = rng(seed ^ 0x6b287d)
  }

  private observe(game: GameSimulation): Plan {
    const { maze, tick } = game
    const me = game.actors[0]
    const melee = me.role === 'assassin'
    const last = this.seen
    const here = cell(me)
    this.visits.set(here, tick)
    // Use positions of visible contacts only. No access to enemy velocity,
    // ability timers, future commands, collision results or meleeTargets.
    let target: Target | undefined
    let best = Infinity
    for (const a of game.actors) {
      if (a === me || !visible(maze, me, a) || !a.hp) continue
      const cost = distance(me, a) - (a.id === last?.id ? 1.8 : 0)
      if (cost >= best) continue
      best = cost
      target = { id: a.id, tick, x: sample(a.x), z: sample(a.z) }
    }
    if (!target && last?.tick === tick - policy.sampleTicks) this.breaks++
    const range = target ? distance(me, target) : Infinity
    let supply: Vec2 | undefined
    let cost = Infinity
    for (const orb of game.orbs) {
      if (!visible(maze, me, orb)) continue
      const urgent = isHealing(orb.kind) && me.hp <= 2
      const useful = (orb.kind === 'armor' && !me.armor) || (orb.kind === 'claw' && !me.claw)
      const score = distance(me, orb) - (urgent ? 14 : useful ? 7 : 3)
      if (score < cost) {
        cost = score
        supply = { x: orb.x, z: orb.z }
      }
    }
    for (const gem of game.crystals) {
      if (!visible(maze, me, gem)) continue
      const score = distance(me, gem) - Math.min(7, gem.value - 1)
      if (score < cost) {
        cost = score
        supply = { x: gem.x, z: gem.z }
      }
    }

    let mode: Mode
    let waypoint: Vec2
    if (supply && (!target || cost < -4 || (range > (melee ? 8 : 6) && cost < range * 0.6))) {
      mode = 'collect'
      waypoint = supply
    } else if (target) {
      const back = range < (melee ? 1.35 : 4) || (me.hp <= 2 && range > 5 && range < 9)
      const circle = !back && range < (melee ? 2.5 : 9)
      mode = back ? 'retreat' : circle ? 'strafe' : 'chase'
      const side = Math.sin(tick * STEP * 2.4) < 0 ? -1 : 1
      const yaw = bearing(me, target) + (back ? Math.PI : circle ? side * Math.PI * 0.5 : 0)
      waypoint = { x: me.x + 4 * Math.sin(yaw), z: me.z + 4 * Math.cos(yaw) }
    } else if (last && tick - last.tick < 25 && distance(me, last) > 1.5) {
      // Check the last known spot briefly. No aim updates behind the wall.
      mode = 'lastSeen'
      waypoint = { x: last.x, z: last.z }
    } else {
      mode = 'roam'
      const exits = neighbors(maze, here)
      exits.sort((a, b) => (this.visits.get(a) ?? -1) - (this.visits.get(b) ?? -1))
      waypoint = center(exits[0] ?? here)
    }

    let focus: Vec2 | undefined
    if (target) {
      const consecutive = last?.id === target.id && tick - last.tick === policy.sampleTicks
      const lead = consecutive && !melee ? 1.55 : 0
      focus = {
        x: target.x + lead * (target.x - (last?.x ?? target.x)),
        z: target.z + lead * (target.z - (last?.z ?? target.z)),
      }
      this.seen = target
    }
    const yawError = (this.random() * 2 - 1) * policy.errorDegrees * Math.PI / 180
    const pitchError = (this.random() * 2 - 1) * 0.039
    return { mode, waypoint, tick, focus, yawError, pitchError }
  }

  read(game: GameSimulation) {
    const me = game.actors[0]
    const eye = cameraPose(game.maze, me, this.arm, STEP)
    this.arm = eye.distance
    if (!me.hp) {
      this.pending.length = 0
      this.active = this.seen = undefined
      this.held = false
      return
    }
    if (game.tick >= this.nextSample) {
      this.pending.push(this.observe(game))
      this.nextSample = game.tick + policy.sampleTicks
    }
    while (this.pending.length && this.pending[0].tick + policy.delayTicks <= game.tick)
      this.active = this.pending.shift()
    const plan = this.active
    if (!plan) return
    this.counts[plan.mode]++
    const melee = me.role === 'assassin'
    const aim = plan.focus
    const from = melee ? me : eye
    const aimYaw = aim ? bearing(from, aim) + plan.yawError : bearing(me, plan.waypoint)
    // Chest height is an estimate, including for large targets. No head tracking.
    const aimPitch = aim && !melee ? Math.atan2(1.1 - eye.y, distance(eye, aim)) + plan.pitchError : -0.1
    const turn = policy.yawRate * STEP
    const dx = Math.round(clamp(angle(aimYaw - me.yaw), -turn, turn) / inputScale)
    const dy = Math.round(clamp(me.pitch - aimPitch, -0.05, 0.05) / inputScale)
    const yaw = me.yaw + dx * inputScale
    const pitch = clamp(me.pitch - dy * inputScale, -40 * Math.PI / 180, 25 * Math.PI / 180)
    const walk = bearing(me, plan.waypoint)
    const sector = Math.round((walk - yaw) / (Math.PI / 4)) * Math.PI / 4
    const stepping = distance(me, plan.waypoint) > 0.32
    const f = stepping ? Math.round(Math.cos(sector)) : 0
    const r = stepping ? Math.round(Math.sin(sector)) : 0
    const len = Math.max(1, Math.hypot(f, r))
    const range = aim ? distance(me, aim) : Infinity
    const facing = Math.abs(angle(aimYaw - yaw))
    const drawFor = this.advanced && range>4.2 ? MAX_CHARGE : clamp(0.1 + (range - 2) * 0.044, 0.11, MAX_CHARGE)
    const held = melee
      ? range < 4.25 && facing < 1.05
      : !!aim && facing < 0.5 && !me.cooldown && me.charge < drawFor
    const release = this.held && !held
    const command: Command = {
      yaw, pitch,
      move: { x: (f * Math.sin(yaw) + r * Math.cos(yaw)) / len || 0, z: (f * Math.cos(yaw) - r * Math.sin(yaw)) / len || 0 },
      draw: held || release, held, release, pressed: held && !this.held,
      camera: (shooter) => cameraPose(game.maze, shooter, eye.distance, STEP),
    }
    // Optional skill comparison. Keep observation, delayed reaction, aim
    // error, map knowledge and ordinary path selection identical.
    if(this.advanced && aim && stepping && !me.stepCooldown && facing<.22 && (
      melee ? (plan.mode==='chase' && range>3.9 && range<7.3) :
        (plan.mode==='retreat' || (plan.mode==='strafe' && me.charge>.22))
    ))command.evade=true
    this.held = held
    return { command, f, r, dx, dy, held }
  }
}
