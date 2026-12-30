import type { Actor } from '../core/types'
import { distanceSq } from '../core/math'

/** Interpolate visual state only. Physics, hit detection and the score never
 * see a fractional tick. Never blend a death, respawn, or teleport. */
export class Presentation {
  readonly actors: Actor[]
  private readonly previous: Actor[]
  constructor(private readonly source: Actor[]) {
    this.actors = source.map((a) => ({ ...a }))
    this.previous = source.map((a) => ({ ...a }))
  }
  save() {
    for (const actor of this.source) Object.assign(this.previous[actor.id], actor)
  }
  sample(alpha: number) {
    for (const actor of this.source) {
      const last = this.previous[actor.id]
      const view = Object.assign(this.actors[actor.id], actor)
      if (!actor.hp || !last.hp || distanceSq(last, actor) > 0.25) continue
      view.x = last.x + (actor.x - last.x) * alpha
      view.y = last.y + (actor.y - last.y) * alpha
      view.z = last.z + (actor.z - last.z) * alpha
      // Keep the human's aim responsive and identical to the release ray.
      if (actor.id) {
        const turn = actor.yaw - last.yaw
        view.yaw = last.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * alpha
        view.pitch = last.pitch + (actor.pitch - last.pitch) * alpha
      }
      if (actor.charging && last.charging) view.charge = last.charge + (actor.charge - last.charge) * alpha
    }
    return this.actors
  }
}
