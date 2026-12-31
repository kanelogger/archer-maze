import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, COOLDOWN, MAX_CHARGE, SIZE } from '../config/balance'
import { clamp, rng } from '../core/math'
import type { Actor, Maze } from '../core/types'
import { sweep } from '../core/collision'
import type { Parts } from './Atelier'
import { perpendicular } from './LimbSkin'
import { bladeFrame } from './Broadhead'

const tau = 2 * Math.PI
const gilt = 0xeabd65,
  bronze = 0x9e5928
const riser = 0.092,
  span = 0.665
const profile = (u: number) => 0.042 * Math.sin(u * 4.68) - 0.257 * u * u + 0.222 * u ** 8
const width = (u: number) => 0.023 - 0.014 * u + 0.005 * Math.sin(Math.PI * u)
const thickness = (u: number) => 0.011 + 0.009 * (1 - u) ** 5 - 0.004 * u

// A legal bow position must be reachable from both shoulders. Express the
// two wrist reach spheres in grip space, then project onto their intersection.
// The resting string, a draw in the air and the relaxed wrist after release
// all use the same solution. No stretching the forearm to fill the last gap.
function sharedReach(goal: V, left: V, right: V, radius: number) {
  const r2 = radius * radius
  const project = (centre: V) => {
    const d = V.Distance(centre, goal)
    return d <= radius ? goal : V.Lerp(centre, goal, radius / d)
  }
  const first = project(left)
  if (V.DistanceSquared(first, right) <= r2) return first
  const second = project(right)
  if (V.DistanceSquared(second, left) <= r2) return second
  // Both wrists are extended. The common boundary is a circle in the
  // bisecting plane of the shoulders after accounting for grip offsets.
  const centre = V.Lerp(left, right, .5)
  const axis = right.subtract(left)
  const span = Math.sqrt(Math.max(0, r2 - axis.lengthSquared() * .25))
  return centre.addInPlace(perpendicular(axis.normalize(), goal.subtract(centre)).scaleInPlace(span))
}

// Push a loaded assembly clear of the hood and the stone without
// steering the shot. Approximate the serving with its two free spans,
// using contact stations from the relaxed and fully flexed recurve.
export interface BowClearance {
  head: V
  wall: V
  plane: number
}

function clearLoadedGrip(
  frame: BowClearance, grip: V, hook: V, bow: V, dir: V, up: V,
  rest: V, scale: number, charge: number,
) {
  const { head, wall, plane } = frame
  const point = rest.add(dir.scale(.95 * scale))
  const line = dir.scale(-(.166 + .132 * charge) * scale)
  const high = line.add(up.scale((.668 - .076 * charge * charge) * scale))
  const low = line.subtract(up.scale((.668 - .045 * charge * charge) * scale))
  const arch = up.scale(.28 * scale).subtract(dir.scale(.03 * charge * scale))
  const horn = up.scale((.757 - .107 * charge * charge) * scale).subtract(dir.scale((.077 + .161 * charge) * scale))
  const lower = up.scale(-(.757 - .083 * charge * charge) * scale).subtract(dir.scale((.077 + .169 * charge) * scale))
  const margin = Math.max(V.Dot(point,wall), V.Dot(high,wall), V.Dot(low,wall), V.Dot(arch,wall),
    V.Dot(horn,wall), V.Dot(lower,wall), V.Dot(rest,wall)) + .024 * scale
  const axis = new V(), delta = new V(), origin = new V()
  let moved = false
  const ease = (start: V, end: V) => {
    end.subtractToRef(start, axis)
    grip.addToRef(start, delta).subtractInPlace(head)
    const u = clamp(-V.Dot(axis, delta) / Math.max(.001, axis.lengthSquared()), 0, 1)
    delta.addInPlace(axis.scaleInPlace(u))
    const d = delta.length()
    if (d >= .16 * scale || d < .00001) return
    grip.addInPlace(delta.scaleInPlace(.16 * scale / d - 1))
    moved = true
  }
  for (let pass = 0; pass < 4; pass++) {
    moved = false
    ease(rest, high)
    ease(rest, low)
    ease(rest, point)
    ease(origin, arch)
    ease(arch, horn)
    const shift = V.Dot(grip, wall) + margin - plane
    if (shift > 0) {
      grip.subtractInPlace(wall.scale(shift))
      moved = true
    }
    if (!moved) break
    grip = sharedReach(grip, bow, hook, .666 * scale)
  }
  return grip
}

export function bowHands(
  left: V, right: V, intended: V, dir: V, up: V, side: V, scale: number,
  charge: number, follow: V, guard?: BowClearance,
) {
  const rest = dir.scale(-(.236 + .464 * charge) * scale)
    .addInPlace(up.scale(.067 * scale))
    .addInPlace(side.scale(.033 * scale))
  const gripOffset = side.scale(-.041 * scale).subtractInPlace(dir.scale(.044 * scale))
    .subtractInPlace(up.scale(.008 * scale))
  const hookOffset = side.scale(.036 * scale).subtractInPlace(dir.scale(.044 * scale))
    .subtractInPlace(up.scale(.008 * scale))
  const bow = left.subtract(gripOffset)
  const hook = right.subtract(hookOffset).subtractInPlace(rest).subtractInPlace(follow)
  let grip = sharedReach(intended, bow, hook, .666 * scale)
  // A wall can turn the string back across the near shoulder. Lower
  // the whole assembly as the elbow folds, before its bend plane can
  // collapse or the fingers pass through the shoulder plate.
  const room = Math.hypot(grip.x - hook.x, grip.z - hook.z) / scale
  const overlap = grip.y - hook.y + .139 * scale
  if (room < .215 && overlap > 0) {
    const w = clamp((.215 - room) / .114, 0, 1)
    const lower = grip.clone()
    lower.y -= (guard ? Math.min(overlap, .172 * scale) : overlap) * w * w * (3 - 2 * w)
    grip = sharedReach(lower, bow, hook, .666 * scale)
  }
  if (guard) grip = clearLoadedGrip(guard, grip, hook, bow, dir, up, rest, scale, charge)
  const nock = grip.add(rest)
  const release = nock.add(follow)
  return { grip, nock, release, bowWrist: grip.add(gripOffset), drawWrist: release.add(hookOffset) }
}

/** Fold the complete weapon along a wall before solving either wrist. In
 * tight quarters a relaxed arrow projects much further than the grip.
 * Preserve the shaft length, bring the point down, and cradle the bow in
 * the plane of the wall. This has no effect on the gameplay shot ray. */
export function clearMasonry(
  maze: Maze, a: Actor, grip: V, dir: V, up: V, scale: number, pull: number, inset = 0, normal?: V, loft = 0,
) {
  const col = Math.floor(a.x / CELL), row = Math.floor(a.z / CELL)
  const id = row * SIZE + col
  const s = scale
  const u = (a.x - col * CELL) / CELL, v = (a.z - row * CELL) / CELL
  const sx = u < .5 ? -1 : 1, sz = v < .5 ? -1 : 1
  const gapX = (Math.min(u, 1 - u) * CELL - inset * Math.abs(normal?.x ?? 0)) / s
  const gapZ = (Math.min(v, 1 - v) * CELL - inset * Math.abs(normal?.z ?? 0)) / s
  const wallX = !!maze.walls[id + sx], wallZ = !!maze.walls[id + sz * SIZE]
  const corner = !wallX && !wallZ && maze.walls[id + sx + sz * SIZE]
  if (!wallX && !wallZ && !corner) return
  const along = .714 - .464 * pull
  const x0 = (grip.x - a.x) / s, z0 = (grip.z - a.z) / s
  const risk = (g: number, d: number, u: number, gap: number) => g + Math.max(
    d * along + .067 * u + .092,
    Math.abs(u) * .77 + .099,
    d * (along - .95) + .067 * u + .108,
  ) - gap
  const ax = risk(x0 * sx, dir.x * sx, up.x * sx, gapX)
  const az = risk(z0 * sz, dir.z * sz, up.z * sz, gapZ)
  if (corner && Math.min(ax, az) < -.06) return
  const excess = corner ? Math.min(ax, az) : Math.max(wallX ? ax : -1, wallZ ? az : -1)
  if (excess <= -.06) return
  // A continuous bisector through an inside corner avoids switching from
  // the X face to the Z face in the middle of a camera pan.
  const wx = wallX || corner ? clamp((1.47 - gapX) / 1.04, 0, 1) : 0
  const wz = wallZ || corner ? clamp((1.47 - gapZ) / 1.04, 0, 1) : 0
  const length = Math.hypot(wx, wz)
  if (length < .001) return
  const nx = sx * wx / length, nz = sz * wz / length
  const inside = wallX && wallZ ? Math.min(wx, wz) ** 2 : 0
  const weight = clamp((excess + .06) / .49, 0, 1)
  const tuck = weight * weight * (3 - 2 * weight)
  const tangent = x0 * nz - z0 * nx
  const flat = tangent + (-.137 - 0.531 * loft - .16 * pull - tangent) * tuck
  const inward = x0 * nx + z0 * nz
  const nearest = wallX && !wallZ ? gapX : wallZ && !wallX ? gapZ : Math.min(gapX, gapZ)
  const face = inward + (Math.min(nearest - .18, .317) - inward) * tuck

  // Rotate in angle space. A vector blend can point through the floor
  // or flip the bow 180 degrees as the actor turns past a doorway.
  const pitch = Math.asin(clamp(dir.y, -1, 1))
  const yaw = Math.atan2(dir.x * nz - dir.z * nx, dir.x * nx + dir.z * nz)
  const turn = -1.48 - .876 * inside - yaw
  const angle = yaw + turn * tuck
  const lowered = pitch + ((-.43 + 0.555 * loft) * (1 - inside) - pitch) * tuck
  const x = nx * Math.cos(angle) + nz * Math.sin(angle)
  const z = nz * Math.cos(angle) - nx * Math.sin(angle)
  const cant = Math.asin(clamp((up.x * dir.z - up.z * dir.x) / Math.cos(pitch), -1, 1)) * (1 - tuck)
  const cp = Math.cos(lowered), sp = Math.sin(lowered)
  const ca = Math.cos(cant), sa = Math.sin(cant)
  dir.set(x * cp, sp, z * cp)
  up.set(-x * sp * ca + z * sa, cp * ca, -z * sp * ca - x * sa)

  // Reserve space for both horn tips, the whole shaft and the string hand.
  let gx = nx * face + nz * flat, gz = nz * face - nx * flat
  const crossedX = Math.max(0, risk(gx * sx, dir.x * sx, up.x * sx, gapX))
  const crossedZ = Math.max(0, risk(gz * sz, dir.z * sz, up.z * sz, gapZ))
  if (corner) {
    // Only one of the two exits has to clear an exposed outside corner.
    const push = Math.min(crossedX, crossedZ)
    gx -= sx * push
    gz -= sz * push
  } else {
    if (wallX) gx -= sx * crossedX
    if (wallZ) gz -= sz * crossedZ
  }
  grip.x = a.x + gx * s
  grip.z = a.z + gz * s
  grip.y += (a.y + (1.02 + 0.294 * loft + .082 * pull) * s - grip.y) * tuck
}

// A relaxed recurve rests against the string for part of its length. As
// tension increases the contact point travels out towards the horn notch.
const groove = Array.from({ length: 13 }, (_, i) => {
  const u = 0.973 - (12 - i) * 0.029
  return { u, bend: profile(u), pad: thickness(u) + 0.002 }
})
function stringPath(x: number, y: number, z: number, depth: number, extent: number) {
  let slope = Infinity,
    contact = 0
  for (let i = 0; i < groove.length; i++) {
    const pt = groove[i]
    const tangent = (pt.bend * depth - pt.pad - z) / (pt.u * extent - y)
    if (tangent < slope) {
      slope = tangent
      contact = i
    }
  }
  let length = 0,
    derivative = 0
  let h = y,
    d = z,
    u = 0
  for (let i = contact; i < groove.length; i++) {
    const pt = groove[i],
      height = pt.u * extent,
      offset = pt.bend * depth - pt.pad
    const segment = Math.hypot(i === contact ? x : 0, height - h, offset - d)
    length += segment
    derivative += ((height - h) * (pt.u - u)) / segment
    h = height
    d = offset
    u = pt.u
  }
  return { length, derivative, contact }
}

function skin(
  scene: Scene,
  name: string,
  positions: number[],
  indices: number[],
  uvs: number[],
  colors: number[],
) {
  const mesh = new Mesh(name, scene)
  const data = new VertexData()
  const normals: number[] = []
  VertexData.ComputeNormals(positions, indices, normals)
  Object.assign(data, { positions, indices, normals, colors, uvs })
  data.applyToMesh(mesh)
  return mesh
}

// A continuous flat-backed laminate, tapering into a recurved horn tip.
// Local Y runs from the grip to the string notch. Z is the bending direction.
export function bowLimb(scene: Scene) {
  const p: number[] = [],
    uv: number[] = [],
    colors: number[] = [],
    indices: number[] = []
  const rows = 36,
    sides = 20
  for (let row = 0; row <= rows; row++) {
    const u = row / rows
    const slope = Math.atan((profile(u + 0.001) - profile(u - 0.001)) / (0.002 * span))
    for (let j = 0; j <= sides; j++) {
      const angle = (j * tau) / sides
      const sn = Math.sin(angle),
        cs = Math.cos(angle)
      const x = width(u) * Math.sign(sn) * Math.abs(sn) ** 0.73
      const depth = thickness(u) * Math.sign(cs) * Math.abs(cs) ** 0.65
      p.push(x, u - (Math.sin(slope) * depth) / span, profile(u) + Math.cos(slope) * depth)
      const horn = u > 0.91 || u < 0.083
      const stripe = Math.abs(cs) < 0.1 || Math.abs(Math.abs(sn) - 0.81) < 0.025
      const rgb = stripe ? 0xf1bc6e : horn ? 0x573327 : cs > 0 ? 0x955626 : 0xad6631
      colors.push((rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, 1)
      uv.push(j / sides, u * 1.75)
      if (row && j) {
        const a = row * (sides + 1) + j - 1
        indices.push(a - sides - 1, a, a + 1, a - sides - 1, a + 1, a - sides)
      }
    }
  }
  return skin(scene, 'laminated recurve', p, indices, uv, colors)
}

// The same three vanes are instanced on every arrow. Roll each shaft on
// insertion so the barred cock feather does not line up across the quiver.
export function flightPlumes(scene: Scene) {
  const p: number[] = [],
    uv: number[] = [],
    colors: number[] = [],
    indices: number[] = []
  // The crest flattens these same three vanes around a wider quill.
  const slices = [0, 0.34, 0.74, 1]
  const rows = 29
  for (let vane = 0; vane < 3; vane++) {
    const random = rng(0xc3af + vane)
    let previous: number[] = []
    for (let i = 0; i <= rows; i++) {
      const u = (i + (i && i < rows ? 0.26 * (random() - 0.5) : 0)) / rows
      const sweep = 0.42 * u * (1 - u)
      const breadth = 0.016 + Math.sin(Math.PI * u) ** 0.78 * (0.72 + 0.33 * u)
      const barb = (random() - 0.52) * 0.084
      const gap = i > 1 && i < rows - 1 && random() < 0.43 ? 0.0015 + 0.006 * random() : 0
      const mark = Math.exp(-(((u - 0.77 - 0.021 * vane) / 0.074) ** 2))
      const shade = (0.86 + 0.18 * random()) * (1 - mark * (vane ? 0.33 : 0.51))
      const add = (v: number, edge: number) => {
        const slit = gap * Math.max(0, (v - 0.34) / 0.66)
        const reach = v * (1 + barb * v - (edge < 0 ? 6.2 * slit : 0))
        const arc = (vane * tau) / 3 + 0.26 * u + 0.158 * v * v
        const radius = 0.216 + breadth * reach
        const index = p.length / 3
        p.push(Math.sin(arc) * radius, u + sweep * reach + edge * slit - 0.5, Math.cos(arc) * radius)
        // U in [2,3] follows a barb from root to tip in the cloth shader.
        uv.push(2 + v, u)
        const light = (0.59 + 0.51 * v) * shade
        colors.push(light, light * (vane ? 1 : 0.913), light * (vane ? 1.035 : 0.761), 1)
        return index
      }
      const row = slices.map((v) => add(v, -1))
      if (i)
        for (let j = 1; j < slices.length; j++) {
          indices.push(previous[j - 1], row[j - 1], row[j], previous[j - 1], row[j], previous[j])
        }
      previous = slices.map((v, k) => (gap && v > 0.49 ? add(v, 1) : row[k]))
    }
  }
  return skin(scene, 'goose flights', p, indices, uv, colors)
}

/** From the head-side binding towards the nock. */
export function feathers(b: Parts, from: V, to: V, s: number, tint: number, roll = 0): void {
  const axis = to.subtract(from)
  const length = axis.length()
  if (length < 0.0001) return
  axis.scaleInPlace(1 / length)
  // The shaft runs along local Y. Spin the fletching there before aligning
  // the shaft, so the quill stays attached for every roll and bow pitch.
  const q = Quaternion.RotationYawPitchRoll(Math.atan2(axis.x, axis.z), Math.acos(clamp(axis.y, -1, 1)), 0)
  q.multiplyInPlace(Quaternion.RotationAxis(V.Up(), roll))
  b.plumes.add(V.Lerp(from, to, 0.5), 0.0172 * s, length, 0.0172 * s, tint, q)
  b.hide.link(from, from.add(axis.scale(0.006 * s)), 0.012 * s, 0x44231b)
  b.brass.link(to, to.subtract(axis.scale(0.004 * s)), 0.012 * s, bronze)
}

function wrap(b: Parts, grip: V, up: V, lateral: V, forward: V, s: number) {
  const at = (y: number) => grip.add(up.scale(y * s))
  b.hide.link(at(-riser), at(riser), 0.042 * s, 0x391d16)
  const tilt = lateral.scale(.002 * s)
  for (let i = 0; i < 11; i++) {
    const y = (i - 5) * .014 + .00072 * Math.cos(i * 2.1)
    const r = .044 + .0008 * Math.abs(i - 5) + .00029 * Math.sin(i * 4)
    const worn = i > 2 && i < 9
    b.hide.link(at(y - .0062).subtract(tilt), at(y + .0062).add(tilt), r * s,
      worn ? (i % 2 ? 0x754932 : 0x81533a) : 0x55311f)
  }
  // A short horn shelf supports the shaft beside the leather wrap.
  const heel = at(.043).addInPlace(lateral.scale(.021 * s))
  const shelf = at(.056).addInPlace(lateral.scale(.034 * s))
  b.hide.link(heel, shelf, .009 * s, 0x45291f)
  b.brass.link(at(.056), shelf.add(lateral.scale(.007 * s)), .006 * s, bronze)
  for (const j of [-1, 1]) {
    b.brass.link(at(j * 0.078), at(j * 0.094), 0.056 * s, bronze)
    b.brass.link(at(j * 0.08), at(j * 0.085), 0.058 * s, gilt)
    const pin = at(j * 0.086).subtract(forward.scale(0.029 * s))
    b.rivet.add(pin, 0.012 * s, 0.012 * s, 0.009 * s, gilt)
  }
}

// The fallen bow lies just above the stones. Project the grip and two
// chords per limb into the same radial falloff batch as the boots.
export function bowContact(
  b: Parts, grip: V, along: V, facing: V, scale: number, age: number, maze?: Maze,
) {
  const height = grip.y / scale
  if (height >= .124 || age >= .478) return
  const contact = clamp((.124 - height) / .088, 0, 1) * clamp((.478 - age) / .039, 0, 1)
  const shade = (from: V, to: V, width: number) => {
    const dx = to.x - from.x, dz = to.z - from.z
    const length = Math.hypot(dx, dz)
    if (length < .001) return
    const center = V.Lerp(from, to, .5)
    center.y = .007
    const breadth = width * scale * contact
    const half = (length * .64 + .04 * scale) * Math.sqrt(contact)
    const end = new V(dx / length * half, 0, dz / length * half)
    // Expand walls by the half-width so the corners of the entire
    // projected strip stay on walkable stone, even at a diagonal.
    const tip = (v: V) => maze ? sweep(maze, center, v, [], -1, breadth * .5)?.point ?? v : v
    const left = tip(center.subtract(end)), right = tip(center.add(end))
    const extent = Math.hypot(right.x - left.x, right.z - left.z)
    if (extent < .002) return
    center.x = (left.x + right.x) * .5
    center.z = (left.z + right.z) * .5
    b.shadows.add(center, breadth, 1, extent, 0xffffff, Quaternion.RotationYawPitchRoll(Math.atan2(dx, dz), 0, 0))
  }
  const at = (side: number, u: number) => grip.add(along.scale(side * (riser + span * u) * scale))
    .addInPlace(facing.scale(profile(u) * scale))
  shade(at(-1, 0), at(1, 0), .142)
  for (const side of [-1, 1]) {
    const elbow = at(side, .45)
    shade(at(side, 0), elbow, .11)
    shade(elbow, at(side, 1), .083)
  }
}

export function drawBow(b: Parts, grip: V, nock: V, dir: V, bowUp: V, a: Actor, s: number): V | undefined {
  const side = V.Cross(bowUp, dir).normalize()
  const plane = V.Cross(side, bowUp).normalize()
  const pull = clamp(a.charge / MAX_CHARGE, 0, 1)
  const time = clamp(COOLDOWN - a.cooldown, 0, COOLDOWN)
  const vibration = a.cooldown > 0 ? Math.exp(-time * 21) * Math.sin(time * tau * 13) : 0
  const tilt = 0.258 * pull - 0.027 * vibration
  const depth = 1 + 0.14 * pull
  const string = nock.add(plane.scale(0.035 * vibration * s))
  const rest = nock.add(dir.scale(0.464 * pull * s))
  wrap(b, grip, bowUp, side, plane, s)

  for (const sign of [-1, 1]) {
    const up = bowUp.scale(sign)
    const base = grip.add(up.scale(riser * s))
    const y = up.scale(Math.cos(tilt)).subtract(plane.scale(Math.sin(tilt)))
    const z = plane.scale(Math.cos(tilt)).add(up.scale(Math.sin(tilt)))
    const x = side.scale(sign)

    // Newton iterations conserve free string plus the portion on the limb.
    const idle = rest.subtract(base).scaleInPlace(1 / s)
    const target = stringPath(V.Dot(idle, x), V.Dot(idle, up), V.Dot(idle, plane), 1, span).length
    const offset = string.subtract(base).scaleInPlace(1 / s)
    const dx = V.Dot(offset, x),
      dy = V.Dot(offset, y),
      dz = V.Dot(offset, z)
    let length = span,
      contact = 0
    for (let i = 0; i < 5; i++) {
      const path = stringPath(dx, dy, dz, depth, length)
      contact = path.contact
      if (Math.abs(path.length - target) < 1e-7) break
      length = clamp(length + (target - path.length) / path.derivative, 0.39, 0.74)
    }
    const extent = length * s
    const q = Quaternion.RotationQuaternionFromAxis(x, y, z)
    b.recurve.add(base, s, extent, depth * s, 0xffffff, q)

    const point = (u: number, edge = 0, back = 0) =>
      base
        .add(y.scale(u * extent))
        .addInPlace(z.scale((profile(u) * depth + thickness(u) * back) * s))
        .addInPlace(x.scale(width(u) * edge * s))
    for (const u of [0.044, 0.092, 0.773, 0.91, 0.973]) {
      const widthScale = u < 0.1 ? 1.14 : 1.03
      b.brass.link(
        point(u - 0.008),
        point(u + 0.008),
        2 * width(u) * widthScale * s,
        u === 0.91 ? bronze : gilt,
        2.38 * thickness(u) * depth * s,
      )
    }
    for (const j of [-1, 1]) {
      const crown = point(0.155, j * 0.87, -0.64)
      b.brass.link(point(0.086, 0, -1.1), crown, 0.0037 * s, gilt)
      b.brass.link(crown, point(0.233, 0, -1.1), 0.0037 * s, bronze)
    }
    const stud = point(0.155, 0, -1.04)
    b.rivet.add(stud, 0.015 * s, 0.029 * s, 0.01 * s, gilt, q)
    b.rivet.add(point(1), 0.019 * s, 0.023 * s, 0.02 * s, bronze, q)
    let previous = string
    for (let i = contact; i < groove.length; i++) {
      const pt = groove[i]
      const next = base.add(y.scale(pt.u * extent)).addInPlace(z.scale((pt.bend * depth - pt.pad) * s))
      b.fletching.link(previous, next, 0.0031 * s, 0xe5d8bd)
      if (i === contact) b.hide.link(string, V.Lerp(string, next, 0.047), 0.005 * s, 0xa57546)
      if (i === groove.length - 1)
        b.hide.link(next, V.Lerp(next, previous, i === contact ? 0.043 : 0.61), 0.006 * s, 0x593b2d)
      previous = next
    }
  }

  if (!a.hp || a.cooldown > 0) return
  const shaft = (distance: number) => nock.add(dir.scale(s * distance))
  const tip = shaft(0.95)
  b.timber.link(nock, shaft(0.901), 0.014 * s, 0xe8c27f)
  b.hide.link(shaft(.004), shaft(.027), .0154 * s, 0x53332a)
  b.brass.link(shaft(.024), shaft(.028), .0167 * s, gilt)
  feathers(b, shaft(0.182), shaft(0.046), s, 0xe8d0aa)
  b.brass.link(shaft(0.837), shaft(0.875), 0.024 * s, gilt)
  b.iron.link(shaft(.872),shaft(.904),.017*s,0xa1b2ba)
  b.point.add(tip,s,s,s,0xffffff,bladeFrame(dir,bowUp))
  for (const sign of [-1, 1]) {
    const wing=shaft(.8637).add(bowUp.scale(sign*.0329*s))
    b.glints.link(V.Lerp(wing,tip,.43),tip,.0036*s,a.claw?0xff5b34:0x6adcff)
  }
  b.glints.add(tip,.012*s,.016*s,.012*s,a.claw?0xff5b34:0x6adcff)
  return tip
}
