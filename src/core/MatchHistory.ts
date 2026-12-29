import { LEVELS, MATCH_TIME, STEP } from '../config/balance'
import type { Actor, GameEvent, Role } from './types'

/** Local, match-scoped record for the results screen. Only scores are sampled;
 * damage and pickup counters are accumulated from actual simulation events. */
export class MatchHistory {
  readonly series: Float64Array[]
  readonly deaths: number[] = []
  role: Role = 'archer'
  peak = LEVELS[0]
  earned = 0
  lost = 0
  shots = 0
  slashes = 0
  hits = 0
  hitTargets = 0
  deflections = 0
  returnHits = 0
  powers = 0
  chain = 0
  bestChain = 0
  bestChainAt = 0
  clutch = false
  private lastKillTick = -Infinity
  private balance = LEVELS[0]
  private slashHit = true

  constructor(count: number) {
    this.series = Array.from({ length: count }, () => new Float64Array(MATCH_TIME + 1).fill(LEVELS[0]))
  }

  setRole(role: Role): void {
    this.role = role
  }

  update(tick: number, actors: Actor[], events: GameEvent[]) {
    this.clutch = false
    for (const e of events) {
      // One uninterrupted life. A stray arrow can still earn a kill
      // after death, but it cannot start a streak for the next life.
      if (e.type === 'kill' && e.source === 0 && actors[0].hp > 0) {
        this.clutch = actors[0].hp === 1 && !actors[0].armor
        this.chain = tick - this.lastKillTick <= Math.round(5 / STEP) ? this.chain + 1 : 1
        this.lastKillTick = tick
        if (this.chain > this.bestChain) {
          this.bestChain = this.chain
          this.bestChainAt = Math.ceil(tick * STEP)
        }
      }
      if (e.type === 'slash' && !e.actor) {
        this.slashes++
        this.slashHit = false
        continue
      }
      if (e.type === 'deflect' && !e.actor) this.deflections++
      if (e.type === 'hurt' && e.source === 0 && e.returned) {
        this.returnHits++
      } else if (e.type === 'hurt' && e.source === 0) {
        if (this.role === 'assassin') {
          this.hitTargets++
          if (!this.slashHit) {
            this.hits++
            this.slashHit = true
          }
        } else {
          this.hits++
        }
      }
      if (e.actor) continue
      switch (e.type) {
        case 'shot':
          this.shots++
          break
        case 'power':
          this.powers++
          break
        case 'xp':
          this.earned += e.value!
          this.balance += e.value!
          this.peak = Math.max(this.balance, this.peak)
          break
        case 'kill':
          this.chain = 0
          this.lastKillTick = -Infinity
          this.deaths.push(tick * STEP)
          this.lost += this.balance - LEVELS[0]
          this.balance = LEVELS[0]
          break
      }
    }
    this.slashHit = true
    if (tick % Math.round(1 / STEP) !== 0) return
    const second = Math.round(tick * STEP)
    for (const a of actors) this.series[a.id][second] = a.xp
  }
}
