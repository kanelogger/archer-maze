import { CELL, RADIUS, RESPAWN, SIZE } from '../config/balance'
import { sweep } from './collision'
import { clamp, forward } from './math'
import type { Actor, Maze, Vec3 } from './types'

export const FOV = (68 * Math.PI) / 180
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
const SHOULDER = 0.86
export const FIRST_PERSON = 0.87 // no world body inside this scaled arm length

export function smooth(value: number) {
  const t = clamp(value, 0, 1)
  return t * t * (3 - 2 * t)
}

// A radial cast alone can lose the full length of the boom when turning just
// past the tangent to a wall. Slide the lens along the wall first, shortening
// the tangential component progressively as the intended orbit turns into it.
// This is a function of the current aim, including on the tick of a release.
function slideBoom(maze: Maze, start: Vec3, goal: Vec3, dx: number, dz: number, scale: number, ceiling: number) {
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

  // A sharp corner can rotate the separating plane by a quarter turn in
  // one step. Tuck only the arm components aimed into exposed masonry
  // before the pivot reaches it. Consider all four corners continuously,
  // even when passing the midpoint of an individual wall section.
  const gx = Math.floor(start.x / CELL), gz = Math.floor(start.z / CELL)
  const walls = maze.walls
  for (let i = gx; i <= gx + 1; i++) {
    for (let j = gz; j <= gz + 1; j++) {
      const tile = j * SIZE + i
      const right = walls[tile] + walls[tile - SIZE]
      const left = walls[tile - 1] + walls[tile - SIZE - 1]
      if (left + right !== 1) continue
      const sx = right ? 1 : -1
      const sz = walls[tile] || walls[tile - 1] ? 1 : -1
      const wx = start.x - i * CELL, wz = start.z - j * CELL
      const clearance = Math.max(0, Math.hypot(wx, wz) - RADIUS * scale)
      // A lens moving parallel to a wall can keep more of its boom. Use
      // the transverse gap as well as radial clearance to avoid zooming
      // in on every buttress during an otherwise unobstructed run.
      const limitX = Math.max(1.9 * clearance + 1.25 * Math.max(0, sx * wx), 3.1 * (-sz * wz - 0.22 * scale))
      const limitZ = Math.max(1.9 * clearance + 1.25 * Math.max(0, sz * wz), 3.1 * (-sx * wx - 0.22 * scale))
      if (sx * x > limitX) x = limitX * sx
      if (sz * z > limitZ) z = limitZ * sz
    }
  }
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
      // On a direct turn into the wall, preserve the original orbit's
      // compression even if an adjacent corner already shortened the arm.
      const clip = normal - limit
      const tuck = Math.max(0, ux * nx + uz * nz - normal) * smooth(clip / (2 * scale))
      const slide = 1 - (clip + tuck) / (1.12 * length)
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
    y: Math.min(ceiling, start.y + (goal.y - start.y) * (span / length) + lift),
  }
  // A slide can approach a second wall. Enforce the hard stop this frame.
  return sweep(maze, start, lens, [], -1, Math.max(0, guard))?.point ?? lens
}

export function cameraPose(maze: Maze, actor: Actor, arm: number, dt: number) {
  const { x, z, yaw, scale } = actor
  const lift = actor.y
  const death = actor.hp ? 0 : Math.min(1, (RESPAWN - actor.respawn) / 0.68)
  const pitch = clamp(actor.pitch, (-40 * Math.PI) / 180, (25 * Math.PI) / 180) * (1 - death) - death * 0.4
  const { x: dx, z: dz } = forward(yaw)
  const start = { x, y: lift + 1.43 * scale, z }
  const tilt = (actor.role === 'assassin' ? assassinFramingAngle : framingAngle) - pitch
  const mid = actor.height / 2
  // Approach the player as we look down or grow. This preserves the framing
  // at the height limit instead of letting the archer rise into the reticle.
  const radius = Math.min(4.14 * scale, (CAMERA_CEILING - mid) / Math.max(0.001, Math.sin(tilt)))
  const back = Math.cos(tilt) * radius
  const side = SHOULDER * scale
  const goal = {
    x: x - dx * back + dz * side,
    z: z - dz * back - dx * side,
    y: clamp(lift + mid + Math.sin(tilt) * radius + death * 0.65, lift + 0.3, lift + CAMERA_CEILING),
  }
  const stop = slideBoom(maze, start, goal, dx, dz, scale, lift + CAMERA_CEILING)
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
  if (actor.hp && sideGap < SHOULDER && distance > 0.48 * scale) {
    const depth = -armX * dx - armZ * dz
    const hood = actor.height + 0.06 * scale
    const drop = -depth * Math.tan(pitch) + distance * 0.035
    const weight = clamp((SHOULDER - sideGap) / (SHOULDER - 0.18), 0, 1)
    const allowed = smooth((distance / scale - 0.48) / (FIRST_PERSON - 0.48))
    lensY = Math.min(lift + CAMERA_CEILING, lensY + Math.max(0, lift + hood + drop - lensY) * smooth(weight) * allowed)
    // Solve the safe depth for the reticle cone at the ceiling, then
    // blend depths. This stays continuous even when aiming nearly level.
    if (lift + hood + drop > lift + CAMERA_CEILING) {
      reach = 1 - weight * allowed * (1 - (CAMERA_CEILING - hood) / drop)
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
