import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { LEVELS, MAX_CHARGE, RESPAWN, SPEEDS, STEP } from '../config/balance'
import { cameraPose, FIRST_PERSON, FOV, smooth } from '../core/cameraPose'
import { hasLineOfSight, sweep } from '../core/collision'
import { stepIndex, stepLength, stepTicks } from '../core/Footing'
import { cadence } from '../core/gait'
import { clamp } from '../core/math'
import type { Actor, Maze, Vec3 } from '../core/types'

export { cameraPose }

const HANDOFF = 0.58
const STOW_TIME = 0.06
const DASH_TIME = stepTicks * STEP
const NEAR_PLANE = .06

/** A corner that forced first person won't let a spectator pull straight
 * back. Find the largest clear sector behind the fallen player's shoulders.
 * Choose a side once, so the camera can't switch walls during the fall. */
function spectatorOffset(maze: Maze, actor: Actor, from: ReturnType<typeof cameraPose>) {
  const origin = { x: actor.x, y: 1.43, z: actor.z }
  let x = 0, z = 0, best = 0
  for (const azimuth of [0, .58, -.58, 1.06, -1.06, 1.38, -1.38, 1.57, -1.57]) {
    const yaw = actor.yaw + azimuth
    const goal = { x: actor.x - 2.18 * Math.sin(yaw), y: 3.18, z: actor.z - 2.18 * Math.cos(yaw) }
    const eye = sweep(maze, origin, goal, [], -1, .36)?.point ?? goal
    const dx = eye.x - actor.x, dz = eye.z - actor.z
    const score = Math.hypot(dx, dz) - .31 * Math.abs(azimuth)
    if (score > best && !sweep(maze, from, eye, [], -1, .29)) {
      x = dx
      z = dz
      best = score
    }
  }
  const dx = 1.24 * Math.sin(actor.yaw) - x
  const dz = 1.24 * Math.cos(actor.yaw) - z
  const angle = Math.atan2(dx, dz) - actor.yaw
  return {
    from, x, z,
    turn: Math.atan2(Math.sin(angle), Math.cos(angle)),
    pitch: Math.atan2(1.03 - 3.18, Math.hypot(dx, dz)),
  }
}

export class ShoulderCamera {
  readonly camera: FreeCamera
  distance = Infinity
  private zoom = 0
  private focal = FOV
  private surge = 0
  private spectator?: ReturnType<typeof spectatorOffset> | false
  private near = false
  private previousYaw?: number
  private roll = 0
  private bankVelocity = 0
  private fallVelocity = 0
  private stride = 0
  private tuck = 0
  private withdraw = 0
  private heldNear = 0
  private steadied = 0
  private stowing = false
  closeMix = 0
  get weaponMix() {
    // One gate drives the whole body, the hand model and the HUD silhouette.
    // No frame may contain both sets of hands, even after a 180 degree turn.
    if (this.closeMix <= HANDOFF) return 0
    if (this.stowing) {
      // The view model squares its lowering weight. Ease the actual wrist
      // travel so a raised limb does not vanish at the top of the screen.
      const progress = (1 - this.closeMix) / (1 - HANDOFF)
      return 1 - 0.6 * Math.sqrt(smooth(progress))
    }
    // Even fully tucked, keep the bow tip in frame and the world rig out.
    return Math.min(this.closeMix, 1 - .74 * smooth(Math.max(this.tuck, this.withdraw)))
  }
  constructor(
    scene: Scene,
    private maze: Maze,
  ) {
    this.camera = new FreeCamera('shoulder', new Vector3(), scene)
    this.camera.inputs.clear()
    // The default TargetCamera only rotates 'up' when roll changes. A
    // respawn with zero roll otherwise inherits the previous life's tilt
    // about a *different* heading. Keep all three basis vectors together.
    this.camera.updateUpVectorFromRotation = true
    this.camera.minZ = NEAR_PLANE
    this.camera.maxZ = 220
    scene.activeCamera = this.camera
  }

  shotOrigin = (actor: Actor) => cameraPose(this.maze, actor, this.distance, STEP)

  update(actor: Actor, dt: number) {
    const previousMix = this.weaponMix
    const wasClose = previousMix > 0
    this.heldNear = wasClose ? this.heldNear + dt : 0
    const pose = cameraPose(this.maze, actor, this.distance, dt)
    const closing = dt && Number.isFinite(this.distance)
      ? (this.distance - pose.distance) / (dt * actor.scale) : 0
    this.distance = pose.distance
    const d = pose.distance / actor.scale
    const speed = Math.hypot(actor.vx, actor.vz)
    const pace = Math.min(2, speed / SPEEDS[0])
    const passing = smooth(pace / .62)
    // At a corner the body can keep moving while the camera slides
    // sideways, briefly folding the boom. Use the available hood clearance
    // before changing perspective. The hard stop below still wins instantly.
    if (d < 1.15 - .19 * passing) this.near = true
    if (d > 1.53 || !actor.hp) this.near = false
    // After a settled close view, let the empty bow follow the hand down
    // for three steps. The lens and release ray still use the live boom.
    // A flick already carries low. Never add time to a draw or a flick.
    this.stowing =
      actor.role === 'archer' && !!actor.hp && !actor.charging && !this.near &&
      wasClose && this.tuck < 0.1 && (this.stowing || (this.closeMix > 0.98 && previousMix > .78))
    if (this.stowing) this.closeMix -= ((1 - HANDOFF) * dt) / STOW_TIME
    else this.closeMix += ((this.near ? 1 : 0) - this.closeMix) * (1 - Math.exp(-dt * 24))
    if (d < FIRST_PERSON && actor.hp) this.closeMix = 1
    if (this.closeMix < 0.007 || !actor.hp) this.closeMix = 0
    // A fast pan along a wall can put the lens at the pivot for only a few
    // ticks. Carry the weapon low through that turn. Never delay retraction
    // or the shot ray. Turning after the bow has settled cannot tuck it again.
    const respawned = this.previousYaw === undefined && dt > 0
    const delta = actor.yaw - (this.previousYaw ?? actor.yaw)
    this.previousYaw = actor.hp ? actor.yaw : undefined
    const angular = dt > 0 ? Math.atan2(Math.sin(delta), Math.cos(delta)) / dt : 0
    const turn = Math.max(smooth((Math.abs(angular) - 5) / 6), passing * smooth((closing - 6) / 8))
    if (!actor.hp || !dt) this.tuck = 0
    else if (!wasClose) {
      // The boom can start short on the first step after death. Let it
      // extend before bringing either weapon all the way up again.
      const pan = .78 * smooth((Math.abs(angular) - 3.2) / 1.28)
      const enter = this.closeMix > HANDOFF
        ? Math.max(pan, .93 * passing, .72 * smooth(speed / 1.76), Number(respawned)) : 0
      this.tuck = Math.max(enter, turn, this.tuck - dt / .07)
    } else if (this.near) {
      const movingAway = smooth((-closing - 2) / 6)
      // Suppress a brief pass through the pivot. If the lens actually
      // stays here, restore the grip even when the player keeps turning.
      const sustain = .9 - .8 * smooth((this.heldNear - .111) / .122)
      this.tuck = Math.max(0, this.tuck - (dt / .15) * (1 - sustain * Math.max(turn, movingAway)))
    }
    // Ease down while the boom extends. Stopping between the two switch
    // distances must not leave a loaded bow or knife half stowed.
    this.steadied = wasClose && this.near && Math.abs(closing) < .66 ? this.steadied + dt : 0
    const entering = this.tuck >= .1 || previousMix < .78
    const withdraw = wasClose && (actor.charging || actor.role === 'assassin' || entering)
      ? smooth((d - 1.08) / .61) * (1 - smooth((this.steadied - .036) / .112)) : 0
    this.withdraw = wasClose ? Math.max(withdraw, this.withdraw - dt / .13) : 0
    // A critically damped shoulder support takes the weight of each foot.
    // Only roll has inertia. Pitch, yaw and the release ray remain live.
    if (!dt || !actor.hp) {
      this.roll = this.stride = this.bankVelocity = this.fallVelocity = 0
    } else {
      this.stride += dt * cadence(pace)
      const lateral = (actor.vx * Math.cos(actor.yaw) - actor.vz * Math.sin(actor.yaw)) / SPEEDS[0]
      const free = 1 - smooth(actor.charge / MAX_CHARGE)
      const foot = Math.sin(this.stride - .53)
      const lean = .0028 * lateral + .0019 * clamp(angular / 5, -1, 1)
      const sway = actor.y > 0 ? 0 : .0016 * foot * Math.min(1, pace)
      if (!actor.y && this.fallVelocity < -1)
        this.bankVelocity += .006 * this.fallVelocity * foot * free
      this.fallVelocity = actor.vy
      const target = clamp(lean + sway, -.005, .005) * free
      const shift = this.roll - target
      const rate = 21
      const travel = (this.bankVelocity + rate * shift) * dt
      const decay = Math.exp(-rate * dt)
      this.bankVelocity = (this.bankVelocity - rate * travel) * decay
      this.roll = clamp(target + (shift + travel) * decay, -.005, .005)
    }
    if (actor.role === 'assassin') {
      this.zoom = 0
      const levelFrac = clamp((actor.level - 1) / (LEVELS.length - 1), 0, 1)
      const targetDeg = actor.speedTime > 0 ? 75 : 68 + 4 * levelFrac
      const targetFov = (targetDeg * Math.PI) / 180
      const alpha = dt > 0 ? 1 - Math.exp(-8 * dt) : 1
      this.focal += (targetFov - this.focal) * alpha
    } else {
      this.zoom += (clamp(actor.charge / MAX_CHARGE, 0, 1) - this.zoom) * (1 - Math.exp(-20 * dt))
      this.focal = FOV - (this.zoom * 6 * Math.PI) / 180
    }
    // A brief optical pull on the burst. Use actual, wall-clipped speed.
    // Holding a sight always uses the unmodified focal length.
    const load = stepIndex(actor) < 0 ? 0 : smooth((speed - actor.speed) * DASH_TIME / (.85 * stepLength))
    if (!dt || !actor.hp || actor.charging) this.surge = 0
    else this.surge += (load - this.surge) * (1 - Math.exp(-dt * (load > this.surge ? 21 : 14)))
    this.camera.fov = this.focal + this.surge * .032
  }

  present(actor: Actor) {
    // The near-plane corners can reach a wall fitting at 32:9. Limit the
    // half diagonal in camera space without changing the camera origin,
    // aim or ordinary screen depth precision. Allow 8 mm beyond the trim.
    const aspect = this.camera.getEngine().getAspectRatio(this.camera)
    this.camera.minZ = aspect > 2 && Number.isFinite(aspect)
      ? Math.max(.02, Math.min(NEAR_PLANE, .122 / Math.sqrt(1 + (1 + aspect ** 2) * Math.tan(this.camera.fov / 2) ** 2)))
      : NEAR_PLANE
    // Cast again at the interpolated origin. Interpolating two free camera
    // positions directly would cut across the inside of a sharp turn.
    const pose = cameraPose(this.maze, actor, this.distance, 0)
    // Lock either decision for this death. The default spectator tilt
    // alone can shorten a free arm through the threshold half a second in.
    if (actor.hp) this.spectator = undefined
    else this.spectator ??= pose.distance < 1.95 && spectatorOffset(this.maze, actor, pose)
    if (this.spectator) {
      // Render only. The fixed-step arm used by shots, host and verifier
      // must stay exactly as it was, including the two seconds after death.
      const { from, x, z, turn, pitch } = this.spectator
      const age = RESPAWN - actor.respawn
      const retreat = smooth(age / .44), rise = smooth(age / .25)
      const tilt = smooth(age / Math.max(.32, Math.abs(from.pitch - pitch) * .39))
      this.camera.position.set(
        from.x + (actor.x + x - from.x) * retreat,
        from.y + (3.18 - from.y) * rise,
        from.z + (actor.z + z - from.z) * retreat,
      )
      this.camera.rotation.set(-from.pitch + (from.pitch - pitch) * tilt, from.yaw + turn * retreat, 0)
      return
    }
    this.camera.position.set(pose.x, pose.y, pose.z)
    this.camera.rotation.set(-pose.pitch, pose.yaw, this.roll)
  }

  project = (p: Vec3) => {
    if (!hasLineOfSight(this.maze, this.camera.position, p)) return null
    const m = this.camera.getTransformationMatrix()
    const v = Vector3.TransformCoordinates(new Vector3(p.x, p.y, p.z), m)
    if (v.z <= 0 || v.z >= 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return null
    return { x: ((1 + v.x) * innerWidth) / 2, y: ((1 - v.y) * innerHeight) / 2 }
  }
}
