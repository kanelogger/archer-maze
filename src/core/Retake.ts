import { STEP } from '../config/balance'
import { keyInterval, type Reel, type Still } from './Reel'
import type { GameSimulation } from './GameSimulation'
import type { Actor } from './types'

export type RetakePlan = {
  source: Reel
  lead: number
  first: number
  last: number
}

export function retakePlan(source: Reel, selected: number): RetakePlan | undefined {
  const { first: start, last } = source
  if (last < 0 || last - start < 30) return
  // At the end of a paused clip offer the last four seconds. On a
  // death frame step back to the last moment when an input could matter.
  let first = Math.min(last,Math.max(start,Math.round(selected)))
  if (last-first < 30) first=Math.max(start,last-Math.round(4/STEP))
  if (!source.get(first).actors[0].hp) {
    let living=first
    while (living>=start && !source.get(living).actors[0].hp) living--
    if (living>=start) {
      first=living
      while (first>start && living-first<30 && source.get(first-1).actors[0].hp) first--
    } else {
      while (first<last && !source.get(first).actors[0].hp) first++
    }
  }
  if (last-first<30) return
  const lead = Math.min(first, Math.ceil(source.leadIn(first)/keyInterval)*keyInterval)
  return {source,lead,first,last}
}

// Fail closed if a future mechanic is missing from the input recording.
// Nothing is ever copied from a still into the simulation.
export function sameMoment(game:GameSimulation, frame:Still) {
  if (game.tick!==frame.tick || game.actors.length!==frame.actors.length ||
      game.arrows.length!==frame.arrows.length || game.crystals.length!==frame.crystals.length ||
      game.orbs.length!==frame.orbs.length) return false
  for (const a of game.actors) {
    const expected=frame.actors[a.id]
    if (!expected || a.x!==expected.x || a.z!==expected.z || a.y!==expected.y ||
        a.hp!==expected.hp || a.armor!==expected.armor || a.xp!==expected.xp ||
        a.yaw!==expected.yaw || a.pitch!==expected.pitch || a.charge!==expected.charge ||
        a.kills!==expected.kills || a.deaths!==expected.deaths || a.stepCooldown!==expected.stepCooldown ||
        a.stepYaw!==expected.stepYaw || a.stepDelay!==expected.stepDelay) return false
  }
  return game.arrows.every((arrow,i)=>{
    const other=frame.arrows[i]
    return arrow.id===other.id && arrow.x===other.x && arrow.y===other.y && arrow.z===other.z &&
      arrow.owner===other.owner
  })
}

export function segmentScore(begin: Actor, end: Actor) {
  return { xp: end.xp-begin.xp, kills: end.kills-begin.kills, deaths: end.deaths-begin.deaths, hp: end.hp }
}
