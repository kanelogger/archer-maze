import { LEVELS, MATCH_TIME, STEP } from '../config/balance'
import type { Actor, GameEvent } from './types'

/** Local, match-scoped record for the results screen. Only scores are sampled;
 * damage and pickup counters are accumulated from actual simulation events. */
export class MatchHistory {
  readonly series: Float64Array[]
  readonly deaths: number[] = []
  peak = LEVELS[0]
  earned = 0
  lost = 0
  shots = 0
  hits = 0
  powers = 0
  private balance = LEVELS[0]

  constructor(count: number) {
    this.series = Array.from({ length: count }, () => new Float64Array(MATCH_TIME + 1).fill(LEVELS[0]))
  }

  update(tick: number, actors: Actor[], events: GameEvent[]) {
    for (const e of events) {
      if (e.type === 'hurt' && e.source === 0) this.hits++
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
          this.deaths.push(tick * STEP)
          this.lost += this.balance - LEVELS[0]
          this.balance = LEVELS[0]
          break
      }
    }
    if (tick % Math.round(1 / STEP) !== 0) return
    const second = Math.round(tick * STEP)
    for (const a of actors) this.series[a.id][second] = a.xp
  }
}
