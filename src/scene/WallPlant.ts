import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { STEP } from '../config/balance'
import { moveCircle } from '../core/collision'
import { clamp } from '../core/math'
import type { Actor, GameEvent, Maze } from '../core/types'
import type { Boot } from './Footwork'

const smooth = (amount: number) => {
  const u = clamp(amount, 0, 1)
  return u * u * (3 - 2 * u)
}

/** A short leg contact in world space. The sole stays on the struck
 * block until the heel peels away. A camera turn cannot drag it round
 * the waist. The underlying ground gait and its contact sounds continue
 * to use the unmodified jump and landing clocks. */
export class WallPlant {
  readonly side: number
  readonly normal: Vector3
  readonly exit: Vector3
  private readonly target: Vector3
  private readonly inset: number
  private readonly press: Quaternion
  private readonly start: Vector3
  private readonly sole = new Vector3()
  private readonly opposite = new Vector3()
  private readonly toe = Quaternion.Identity()

  constructor(actor: Actor, event: GameEvent, readonly time: number, private readonly depth = 0) {
    const point = event.hit!
    const n = this.normal = new Vector3(point.x - event.x, 0, point.z - event.z).normalize()
    const tangent = this.exit = new Vector3(Math.sin(event.yaw!), 0, Math.cos(event.yaw!))
    this.start = new Vector3(event.x, event.y ?? 0, event.z)
    const front = new Vector3(Math.sin(actor.yaw), 0, Math.cos(actor.yaw))
    const right = new Vector3(front.z, 0, -front.x)
    const lateral = Vector3.Dot(n, right)
    this.side = Math.abs(lateral) > .3 ? Math.sign(lateral) : -Math.sign(Vector3.Dot(tangent, right)) || 1
    const heel = Vector3.Dot(n, front) < -.42
    if (heel) {
      // A backward dash meets the stone with the rear heel. Twisting
      // the instep through 180 degrees would invert the ankle.
      this.press = Quaternion.RotationYawPitchRoll(Math.atan2(-n.x, -n.z), .27, 0)
    } else {
      const forward = Vector3.Up().addInPlace(tangent.scale(Vector3.Dot(tangent, front) < -.3 ? -.68 : .68))
      const up = n.negate()
      const side = Vector3.Cross(up, forward).normalize()
      this.press = Quaternion.RotationQuaternionFromAxis(side, up, Vector3.Cross(side, up))
    }
    this.inset = heel ? .11 : .104
    this.target = new Vector3(point.x, point.y + (heel ? .035 * actor.scale : 0), point.z)
      .subtractInPlace(n.scale(this.inset * actor.scale + depth))
  }

  sample(time: number, a: Actor, boots: Boot[], alpha: number, scale: number, maze?: Maze) {
    const age = time - this.time
    if (age <= -STEP || age >= .205 || !a.hp) return
    const n = this.normal, exit = this.exit
    const boot = boots[this.side < 0 ? 0 : 1]
    const other = boots[this.side < 0 ? 1 : 0]
    const distance = Math.hypot(a.x - this.start.x, a.z - this.start.z) / scale
    const gather = smooth(1 + age / STEP)
    const brace = gather * (1 - smooth((age - .021) / .184))
    const contact = gather * (1 - smooth((age - .005) / .044)) * (1 - smooth((distance - .224) / .369))
    const rotation = gather * (1 - smooth((age - .006) / .062))
    const fold = gather * (1 - smooth((age - .017) / .102))
    const peel = fold * (1 - contact)
    // Oak leaves, hinge straps and reliefs stand proud of the logical
    // wall plane. Use the same sampled surface that receives the print.
    // An arrow can still span a gate after both knees have cleared it.
    const weapon = this.depth * Math.min(1, 2 * gather) * (1 - smooth((distance * scale - 1.84) / 1.17))
    const facing = this.depth * (1 - smooth((distance * scale - .5) / .56))
    const toe = this.toe
    Quaternion.RotationYawPitchRollToRef(boot.heading(alpha), boot.pitch(alpha), 0, toe)
    Quaternion.SlerpToRef(toe, this.press, rotation, toe)
    const ankle = Vector3.LerpToRef(boot.position(alpha), this.target, contact, this.sole)
    ankle.addInPlaceFromFloats(
      -(n.x * .041 + exit.x * .175) * peel * scale,
      .122 * peel * scale,
      -(n.z * .041 + exit.z * .175) * peel * scale,
    )
    // Clear the swinging foot out of the path of the sole pushing off.
    // Even a lateral burst begun on the wrong gait phase leads into the
    // new direction with the unweighted knee.
    const free = this.opposite.set(
      a.x + (.247 * exit.x - .139 * n.x) * scale,
      a.y + .231 * scale,
      a.z + (.247 * exit.z - .139 * n.z) * scale,
    )
    Vector3.LerpToRef(other.position(alpha), free, fold, free)
    if (maze && fold > 0) {
      // The toes need extra room during the roll from a vertical sole
      // back to a horizontal flying foot. Protect the neighbouring face
      // at an inside corner independently of the contact plane.
      const local = n.applyRotationQuaternion(toe.conjugate())
      const width = .078 * Math.abs(local.x) + .103 * Math.abs(local.y)
      const reach = Math.max(.218 * local.z, -.089 * local.z)
      const clearance = (width + reach) * scale
      const gap = (ankle.x - this.target.x) * n.x + (ankle.z - this.target.z) * n.z
      const correction = Math.max(0, gap + clearance - this.inset * scale - (this.depth - facing))
      ankle.x -= n.x * correction
      ankle.z -= n.z * correction
      const safe = moveCircle(maze, a, { x: ankle.x - a.x, z: ankle.z - a.z }, Math.min(clearance, .205 * scale))
      ankle.x = safe.x
      ankle.z = safe.z
      const room = moveCircle(maze, a, { x: free.x - a.x, z: free.z - a.z }, .219 * scale)
      free.x = room.x
      free.z = room.z
    }
    return { ankle, free, toe, brace, fold, weapon, normal: n, exit, side: this.side, depth: facing * gather }
  }
}
