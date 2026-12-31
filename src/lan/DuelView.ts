import { STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { moveCircle } from '../core/collision'
import { moveSpeed } from '../core/combat'
import { displacement, stepDestination, stepIndex, strideAt } from '../core/Footing'
import { compareRank } from '../core/progression'
import type { Actor, Command, GameEvent } from '../core/types'
import type { Seat, Snapshot } from './protocol'

// Keep object identity for the scene's rigs, light probes and arrow trails.
function sync<T extends { id: number }>(current: T[], incoming: T[]) {
  const existing = new Map(current.map(item => [item.id, item]))
  current.length = 0
  for (const item of incoming) current.push(Object.assign(existing.get(item.id) ?? {}, item))
}

/** The server owns every outcome. Project its seats into the renderer's local
 * convention once, with the local seat at id 0, including event sources and projectiles. */
export class DuelView extends GameSimulation {
  constructor(seed: number, readonly seat: Seat, initial: Snapshot) {
    super(seed, false, initial.actors[seat].role, initial.actors.map(a => ({ name: a.name, role: a.role })))
    this.copyWorld(initial)
    this.history.setRole(this.actors[0].role)
  }

  // Local id 0 belongs to the viewer; the old server id 0 takes the viewer's old slot.
  private local(id: number): number {
    return id === 0 ? this.seat : id === this.seat ? 0 : id
  }

  override rankings() {
    // Ties resolve by server id so every client shows the same standings.
    return [...this.actors].sort((a, b) => compareRank(a, b) || this.local(a.id) - this.local(b.id))
  }

  private copyWorld(snapshot: Snapshot, early?:Snapshot['between']) {
    for (const actor of snapshot.actors) {
      const id = this.local(actor.id)
      Object.assign(this.actors[id], actor, early?.actors[actor.id], { id })
    }
    sync(this.arrows, (early?.arrows??snapshot.arrows).map(a => ({ ...a, owner: this.local(a.owner) })))
    if(early)return
    sync(this.crystals, snapshot.crystals.map(c => ({ ...c, pull: c.pull && { ...c.pull, id: this.local(c.pull.id) } })))
    sync(this.orbs, snapshot.orbs)
  }

  private localEvent(event: GameEvent): GameEvent {
    const source = event.source === undefined ? undefined : this.local(event.source)
    if (event.flight) event = { ...event, flight: { ...event.flight, owner: this.local(event.flight.owner) } }
    if (event.crystal?.pull) {
      const crystal = { ...event.crystal, pull: { ...event.crystal.pull, id: this.local(event.crystal.pull.id) } }
      return { ...event, actor: this.local(event.actor), source, crystal }
    }
    return { ...event, actor: this.local(event.actor), source }
  }

  receive(snapshot: Snapshot, presentStep: () => void) {
    if (snapshot.tick <= this.tick) return
    const half=snapshot.tick===this.tick+2?snapshot.between:undefined
    this.copyWorld(snapshot,half)
    // A broadcast spans two simulation steps. Present both in order, including
    // empty steps, so footsteps, hit reactions and melee contacts keep their clock.
    while (this.tick < snapshot.tick) {
      this.tick++
      if(half && this.tick===snapshot.tick)this.copyWorld(snapshot)
      this.events.length = 0
      const batch = snapshot.events.find(batch => batch.tick === this.tick)
      if (batch) for (const e of batch.events) {
        const event = this.localEvent(e)
        this.chimes.hear(event, this.tick)
        this.events.push(event)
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
    // Step prediction advances the next two chords independently so
    // a late turn or the final step cannot overshoot the real path.
    let pos = { x: player.x, z: player.z }
    let time = Math.min(2 * STEP, seconds)
    const phase = stepIndex(player)
    if (phase >= 0 && !player.stagger) {
      for (let i = 1; i <= 2 && time > 0; i++) {
        const distance = strideAt(phase + i) * Math.min(1, time / STEP)
        if (!distance) break
        const delta = { x: Math.sin(player.stepYaw!) * distance, z: Math.cos(player.stepYaw!) * distance }
        pos = stepDestination(this.maze, pos, delta, player.radius)
        time -= STEP
      }
    } else {
      const delta = displacement(player, input.move, moveSpeed(player), time)
      pos = moveCircle(this.maze, player, delta, player.radius)
    }
    Object.assign(self, pos, { yaw: input.yaw, pitch: input.pitch })
  }
}
