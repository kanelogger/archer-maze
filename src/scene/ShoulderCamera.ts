import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { LEVELS, MAX_CHARGE, SPEEDS, STEP } from '../config/balance'
import { cameraPose, FIRST_PERSON, FOV, smooth } from '../core/cameraPose'
import { hasLineOfSight } from '../core/collision'
import { cadence } from '../core/gait'
import { clamp } from '../core/math'
import type { Actor, Maze, Vec3 } from '../core/types'

export { cameraPose }

const HANDOFF = 0.58
const STOW_TIME = 0.06

export class ShoulderCamera {
  readonly camera: FreeCamera
  distance = Infinity
  private zoom = 0
  private near = false
  private previousYaw?: number
  private roll = 0
  private stride = 0
  private tuck = 0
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
    return Math.min(this.closeMix, 1 - 0.74 * smooth(this.tuck))
  }
  constructor(
    scene: Scene,
    private maze: Maze,
  ) {
    this.camera = new FreeCamera('shoulder', new Vector3(), scene)
    this.camera.inputs.clear()
    this.camera.minZ = 0.06
    this.camera.maxZ = 220
    scene.activeCamera = this.camera
  }

  shotOrigin = (actor: Actor) => cameraPose(this.maze, actor, this.distance, STEP)

  update(actor: Actor, dt: number) {
    const wasClose = this.weaponMix > 0
    const pose = cameraPose(this.maze, actor, this.distance, dt)
    this.distance = pose.distance
    const d = pose.distance / actor.scale
    if (d < 1.15) this.near = true
    if (d > 1.53 || !actor.hp) this.near = false
    // After a settled close view, let the empty bow follow the hand down
    // for three steps. The lens and release ray still use the live boom.
    // A flick already carries low. Never add time to a draw or a flick.
    this.stowing =
      actor.role === 'archer' && !!actor.hp && !actor.charging && !this.near &&
      wasClose && this.tuck < 0.1 && (this.stowing || this.closeMix > 0.98)
    if (this.stowing) this.closeMix -= ((1 - HANDOFF) * dt) / STOW_TIME
    else this.closeMix += ((this.near ? 1 : 0) - this.closeMix) * (1 - Math.exp(-dt * 24))
    if (d < FIRST_PERSON && actor.hp) this.closeMix = 1
    if (this.closeMix < 0.007 || !actor.hp) this.closeMix = 0
    // A fast pan along a wall can put the lens at the pivot for only a few
    // ticks. Carry the weapon low through that turn. Never delay retraction
    // or the shot ray. Turning after the bow has settled cannot tuck it again.
    const delta = actor.yaw - (this.previousYaw ?? actor.yaw)
    this.previousYaw = actor.hp ? actor.yaw : undefined
    const angular = dt > 0 ? Math.atan2(Math.sin(delta), Math.cos(delta)) / dt : 0
    const turn = smooth((Math.abs(angular) - 5) / 6) // radians/sec
    if (!actor.hp || !dt) this.tuck = 0
    else if (!wasClose) this.tuck = Math.max(turn, this.tuck - dt / 0.07)
    else if (this.near) this.tuck = Math.max(0, this.tuck - (dt / 0.15) * (1 - 0.9 * turn))
    // Residual shoulder roll after the operator stabilises the horizon.
    // Roll about the optical axis only. Pitch, yaw and the release ray
    // remain live, and a drawn bow settles to a steady sight.
    if (!dt || !actor.hp) {
      this.roll = this.stride = 0
    } else {
      const pace = Math.min(2, Math.hypot(actor.vx, actor.vz) / SPEEDS[0])
      this.stride += dt * cadence(pace)
      const lateral = (actor.vx * Math.cos(actor.yaw) - actor.vz * Math.sin(actor.yaw)) / SPEEDS[0]
      const lean = 0.0028 * lateral + 0.0019 * clamp(angular / 5, -1, 1)
      const sway = 0.0011 * Math.sin(this.stride - 0.53) * Math.min(1, pace)
      const target = clamp(lean + sway, -0.005, 0.005) * (1 - smooth(actor.charge / MAX_CHARGE))
      this.roll += (target - this.roll) * (1 - Math.exp(-dt * 11))
    }
    if (actor.role === 'assassin') {
      this.zoom = 0
      const levelFrac = clamp((actor.level - 1) / (LEVELS.length - 1), 0, 1)
      const targetDeg = actor.speedTime > 0 ? 75 : 68 + 4 * levelFrac
      const targetFov = (targetDeg * Math.PI) / 180
      const alpha = dt > 0 ? 1 - Math.exp(-8 * dt) : 1
      this.camera.fov += (targetFov - this.camera.fov) * alpha
    } else {
      this.zoom += (clamp(actor.charge / MAX_CHARGE, 0, 1) - this.zoom) * (1 - Math.exp(-20 * dt))
      this.camera.fov = FOV - (this.zoom * 6 * Math.PI) / 180
    }
  }

  present(actor: Actor) {
    // Cast again at the interpolated origin. Interpolating two free camera
    // positions directly would cut across the inside of a sharp turn.
    const pose = cameraPose(this.maze, actor, this.distance, 0)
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
