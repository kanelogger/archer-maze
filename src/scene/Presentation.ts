import { STEP } from '../config/balance'
import type { Actor } from '../core/types'
import { distanceSq } from '../core/math'

// Timers start as whole seconds and become fractional in play. Keep
// floating-point slots in the render copies so the first respawn does
// not invalidate every optimized cloth and limb reader. Object.assign
// replaces all six required fields with their exact simulation values.
function visualActor(actor: Actor): Actor {
  return Object.assign({
    invulnerable: STEP, speedTime: STEP, respawn: STEP,
    armorTime: STEP, cooldown: STEP, charge: STEP,
  }, actor)
}

/** Interpolate visual state only. Physics, hit detection and the score never
 * see a fractional tick. Never blend a death, respawn, or teleport. */
export class Presentation {
  readonly actors: Actor[]
  private readonly previous: Actor[]
  private middle?:Actor[]
  private paired=false
  constructor(private readonly source: Actor[]) {
    this.actors = source.map(visualActor)
    this.previous = source.map(visualActor)
  }
  save() {
    this.paired=false
    for (const actor of this.source) Object.assign(this.previous[actor.id], actor)
  }
  saveMiddle(){
    if(!this.middle)this.middle=this.source.map(visualActor)
    else for(const actor of this.source)Object.assign(this.middle[actor.id],actor)
    this.paired=true
  }

  sample(alpha: number) {
    let source=this.source,previous=this.previous
    if(this.paired&&this.middle){
      if(alpha<.5){source=this.middle;alpha*=2}
      else {previous=this.middle;alpha=2*alpha-1}
    }
    for (const actor of source) {
      const last = previous[actor.id]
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
