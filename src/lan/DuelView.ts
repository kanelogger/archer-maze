import { STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { moveCircle } from '../core/collision'
import { moveSpeed } from '../core/combat'
import { displacement } from '../core/Footing'
import { compareRank } from '../core/progression'
import type { Actor, Command, GameEvent } from '../core/types'
import type { Seat, Snapshot } from './protocol'

// Keep object identity for the scene's rigs, light probes and arrow trails.
function sync<T extends { id: number }>(current: T[], incoming: T[]) {
  const existing = new Map(current.map(item => [item.id, item]))
  current.length = 0
  for (const item of incoming) current.push(Object.assign(existing.get(item.id) ?? {}, item))
}

/** The server owns every outcome. Project its two seats into the renderer's
 * local convention once, including the source of every event and projectile. */
export class DuelView extends GameSimulation {
  constructor(seed: number, readonly seat: Seat, initial: Snapshot) {
    super(seed, false, initial.actors[seat].role, initial.actors)
    this.copyWorld(initial)
    this.history.setRole(this.actors[0].role)
  }

  override rankings() {
    // Use the server's stable tie order even for the second player's HUD.
    const ordered = this.seat ? [this.actors[1], this.actors[0]] : [...this.actors]
    return ordered.sort(compareRank)
  }

  private copyWorld(snapshot: Snapshot) {
    for (const actor of snapshot.actors) {
      const id = actor.id ^ this.seat
      Object.assign(this.actors[id], actor, { id })
    }
    sync(this.arrows, snapshot.arrows.map(a => ({ ...a, owner: a.owner ^ this.seat })))
    sync(this.crystals, snapshot.crystals.map(c=>({...c,pull:c.pull&&{...c.pull,id:c.pull.id^this.seat}})))
    sync(this.orbs, snapshot.orbs)
  }

  private localEvent(event: GameEvent): GameEvent {
    const source = event.source === undefined ? undefined : event.source ^ this.seat
    if(event.flight)event={...event,flight:{...event.flight,owner:event.flight.owner^this.seat}}
    if(event.crystal?.pull) {
      const crystal={...event.crystal,pull:{...event.crystal.pull,id:event.crystal.pull.id^this.seat}}
      return {...event,actor:event.actor^this.seat,source,crystal}
    }
    return { ...event, actor: event.actor ^ this.seat, source }
  }

  receive(snapshot: Snapshot, presentStep: () => void) {
    if (snapshot.tick <= this.tick) return
    this.copyWorld(snapshot)
    // A broadcast spans two simulation steps. Present both in order, including
    // empty steps, so footsteps, hit reactions and melee contacts keep their clock.
    while (this.tick < snapshot.tick) {
      this.tick++
      this.events.length = 0
      const batch = snapshot.events.find(batch => batch.tick === this.tick)
      if (batch) for (const e of batch.events) {
        this.chimes.hear(e, this.tick)
        this.events.push(this.localEvent(e))
      }
      this.history.update(this.tick, this.actors, this.events)
      presentStep()
    }
  }

  // Only predict the visible pose, for at most one snapshot. Never send a
  // position, camera origin or hit, or change the authoritative player.
  preview(self: Actor, input: Command, seconds: number) {
    if (!self.hp) return
    const player = this.actors[0]
    const delta = displacement(player, input.move, moveSpeed(player), Math.min(2 * STEP, seconds))
    const pos = moveCircle(this.maze, player, delta, player.radius)
    Object.assign(self, pos, { yaw: input.yaw, pitch: input.pitch })
  }
}
