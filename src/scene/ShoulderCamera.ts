import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, LEVELS, MAX_CHARGE, RESPAWN, SIZE, STEP } from '../config/balance'
import { hasLineOfSight, sweep } from '../core/collision'
import { clamp, forward } from '../core/math'
import type { Actor, Maze, Vec3 } from '../core/types'

const FOV = (68 * Math.PI) / 180
const CAMERA_CEILING = 3.3
const BODY_ANCHOR = 0.65
const ASSASSIN_BODY_ANCHOR = 0.78
// At neutral zoom the archer's mid-height projects to 65% of the viewport,
// while the assassin sits lower at 78% so the camera rides higher (~2.95 m at
// spawn pitch -0.15 rad) below the 3.3 m ceiling. Orbit around that reference
// while keeping the optical axis on the shot ray.
const framingAngle = Math.atan((2 * BODY_ANCHOR - 1) * Math.tan(FOV / 2))
const assassinFramingAngle = Math.atan((2 * ASSASSIN_BODY_ANCHOR - 1) * Math.tan(FOV / 2))
const CAMERA_RADIUS = 0.36 // wall fittings project up to 0.23 m, plus the near plane
const FIRST_PERSON = 0.87 // no world body inside this scaled arm length
const HANDOFF = 0.58
const STOW_TIME = 0.06

function smooth(value: number) {
  const t = clamp(value, 0, 1)
  return t * t * (3 - 2 * t)
}

// A radial cast alone can lose the full length of the boom when turning just
// past the tangent to a wall. Slide the lens along the wall first, shortening
// the tangential component progressively as the intended orbit turns into it.
// This is a function of the current aim, including on the tick of a release.
function slideBoom(maze: Maze, start: Vec3, goal: Vec3, dx: number, dz: number, scale: number) {
  const ux = goal.x - start.x,
    uz = goal.z - start.z
  const length = Math.hypot(ux, uz)
  const reach = length + CAMERA_RADIUS
  const x0 = Math.max(0, Math.floor((start.x - reach) / CELL))
  const x1 = Math.min(SIZE - 1, Math.floor((start.x + reach) / CELL))
  const z0 = Math.max(0, Math.floor((start.z - reach) / CELL))
  const z1 = Math.min(SIZE - 1, Math.floor((start.z + reach) / CELL))
  let x = ux,
    z = uz,
    guard = CAMERA_RADIUS
  for (let i = x0; i <= x1; i++) {
    for (let j = z0; j <= z1; j++) {
      const tile = j * SIZE + i
      if (!maze.walls[tile]) continue
      const wx = clamp(start.x, i * CELL, (i + 1) * CELL) - start.x
      const wz = clamp(start.z, j * CELL, (j + 1) * CELL) - start.z
      const sx = Math.sign(wx),
        sz = Math.sign(wz)
      // A seam inside a flat wall is not an exposed corner.
      if (wx && wz && (maze.walls[tile - sx] || maze.walls[tile - sz * SIZE])) continue
      const distance = Math.hypot(wx, wz)
      if (!distance || distance > reach) continue

      // At an exposed corner favour the face the lens can slide past.
      // Broaden the blend near the player to avoid switching faces suddenly.
      const width = CAMERA_RADIUS + Math.max(0, CELL - 2 * distance)
      const ax = wx / (width + Math.max(0, sx * (ux - wx) + CAMERA_RADIUS))
      const az = wz / (width + Math.max(0, sz * (uz - wz) + CAMERA_RADIUS))
      const norm = Math.hypot(ax, az)
      const nx = ax / norm,
        nz = az / norm
      const padding = Math.abs(nx) + Math.abs(nz)
      const plane = wx * nx + wz * nz
      // The round actor can safely graze a corner inside the cast's square
      // padding. Inscribe that padding on the separating plane in this case.
      guard = Math.min(guard, plane / padding - 0.001)
      const limit = Math.max(0, plane - CAMERA_RADIUS * padding)
      const normal = x * nx + z * nz
      if (normal <= limit) continue
      const slide = 1 - (normal - limit) / (1.12 * length)
      x = (x - nx * normal) * slide + nx * limit
      z = (z - nz * normal) * slide + nz * limit
    }
  }
  const span = Math.hypot(x, z)
  const centred = smooth(1 - Math.abs(x * dz - z * dx) / (0.84 * scale))
  const lift = 0.46 * scale * centred * Math.min(1, span / (2 * scale))
  const lens = {
    x: start.x + x,
    z: start.z + z,
    y: Math.min(CAMERA_CEILING, start.y + (goal.y - start.y) * (span / length) + lift),
  }
  // A slide can approach a second wall. Enforce the hard stop this frame.
  return sweep(maze, start, lens, [], -1, Math.max(0, guard))?.point ?? lens
}

export function cameraPose(maze: Maze, actor: Actor, arm: number, dt: number) {
  const { x, z, yaw, scale } = actor
  const death = actor.hp ? 0 : Math.min(1, (RESPAWN - actor.respawn) / 0.68)
  const pitch = clamp(actor.pitch, (-40 * Math.PI) / 180, (25 * Math.PI) / 180) * (1 - death) - death * 0.4
  const { x: dx, z: dz } = forward(yaw)
  const start = { x, y: 1.43 * scale, z }
  const tilt = (actor.role === 'assassin' ? assassinFramingAngle : framingAngle) - pitch
  const mid = actor.height / 2
  // Approach the player as we look down or grow. This preserves the framing
  // at the height limit instead of letting the archer rise into the reticle.
  const radius = Math.min(4.14 * scale, (CAMERA_CEILING - mid) / Math.max(0.001, Math.sin(tilt)))
  const back = Math.cos(tilt) * radius
  const side = 0.86 * scale
  const goal = {
    x: x - dx * back + dz * side,
    z: z - dz * back - dx * side,
    y: clamp(mid + Math.sin(tilt) * radius + death * 0.65, 0.3, CAMERA_CEILING),
  }
  const stop = slideBoom(maze, start, goal, dx, dz, scale)
  const vx = stop.x - x,
    vy = stop.y - start.y,
    vz = stop.z - z
  const length = Math.max(0.001, Math.hypot(vx, vy, vz))
  // Collapse immediately. Damp only extension so a corner never drags us through stone.
  const distance = Math.min(length, length - (length - arm) * Math.exp(-18 * dt))
  const t = distance / length
  const armX = vx * t,
    armZ = vz * t
  let lensY = start.y + vy * t
  let reach = 1
  // After a wall folds the shoulder inward, the aim ray can cross the hood
  // even while the rig is still in third person. Raise only the lens, keeping
  // boom travel (and thus the first-person gate) independent of this offset.
  const sideGap = Math.abs(armX * dz - armZ * dx) / scale
  if (actor.hp && sideGap < 0.7 && distance > 0.48 * scale) {
    const depth = -armX * dx - armZ * dz
    const drop = -depth * Math.tan(pitch)
    // Clear the hood and a narrow cone around the crosshair, easing out
    // across the shoulder and as the first-person rig takes over.
    const need = actor.height + 0.06 * scale + distance * 0.035 + drop
    const lift = smooth((0.7 - sideGap) / 0.5) * smooth((distance / scale - 0.48) / (FIRST_PERSON - 0.48))
    lensY += Math.max(0, need - lensY) * lift
    // A large archer aiming down can run out of height. Move in along the
    // already cleared horizontal segment to regain the same sightline.
    if (lensY > CAMERA_CEILING && drop > 0) {
      reach = clamp(1 - (lensY - CAMERA_CEILING) / drop, 0, 1)
      lensY = CAMERA_CEILING
    }
  }
  return {
    x: x + armX * reach,
    y: lensY,
    z: z + armZ * reach,
    distance,
    pitch,
    yaw,
  }
}

export class ShoulderCamera {
  readonly camera: FreeCamera
  distance = Infinity
  private zoom = 0
  private near = false
  private previousYaw?: number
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
    const speed = dt > 0 ? Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) / dt : 0
    const turn = smooth((speed - 5) / 6) // radians/sec
    if (!actor.hp || !dt) this.tuck = 0
    else if (!wasClose) this.tuck = Math.max(turn, this.tuck - dt / 0.07)
    else if (this.near) this.tuck = Math.max(0, this.tuck - (dt / 0.15) * (1 - 0.9 * turn))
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
    this.camera.rotation.set(-pose.pitch, pose.yaw, 0)
  }

  project = (p: Vec3) => {
    if (!hasLineOfSight(this.maze, this.camera.position, p)) return null
    const m = this.camera.getTransformationMatrix()
    const v = Vector3.TransformCoordinates(new Vector3(p.x, p.y, p.z), m)
    if (v.z <= 0 || v.z >= 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) return null
    return { x: ((1 + v.x) * innerWidth) / 2, y: ((1 - v.y) * innerHeight) / 2 }
  }
}
