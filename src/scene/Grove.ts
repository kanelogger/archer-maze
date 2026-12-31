import type { Scene } from '@babylonjs/core/scene'
import { Vector3 as V, Quaternion } from '@babylonjs/core/Maths/math.vector'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Batch } from './Batch'
import type { Lighting } from './Lighting'
import { WALL_HEIGHT } from '../config/balance'
import { distanceSq, rng } from '../core/math'
import type { Rng, Vec3 } from '../core/types'
import type { Face } from '../core/Courtyard'
import { copingJoints, keepsVista } from './Stonework'

type Branches = { wood: Pick<Batch, 'link'>; leaves: Pick<Batch, 'add' | 'slot'> }
const turn = 2 * Math.PI
const bark = [0x483c34, 0x33282a, 0x4e3c32, 0x3d322f]
// The atlas already contains autumn pigment. Keep a grey component
// in the dye so the entire crown does not glow red in a blue shadow.
const russet = [0xcc896a, 0xf09663, 0xeb7544, 0xc36a52, 0xfdb06d]
const copper = [0xbba38e, 0xeecc99, 0xeac7a1, 0xd7b197, 0xab8766]
const straw = [0xb0c392, 0xe1dc9a, 0xcfcc89, 0xc8cbad, 0xdee3b7]
const palette = (colors: number[], random: Rng) => colors[Math.floor(random() * colors.length)]
const rotate = Quaternion.RotationYawPitchRoll

// The same leaf atlas as the floor litter. Each leaf is hinged along its
// midrib. Orientation, folding and size change at each lateral bud.
function shoot(scene: Scene) {
  const random = rng(0xaa153b)
  const p: number[] = [],
    uv: number[] = [],
    idx: number[] = [],
    normals: number[] = []
  for (let j = 0; j < 6; j++) {
    const angle = turn * j * 0.382
    const u = 0.103 + j * 0.144
    const reach = 0.454 - 0.193 * u
    const startX = Math.cos(angle) * reach,
      startY = 0.52 * Math.sin(angle) * reach
    for (let i = 0; i < 7; i++) {
      const progress = 0.145 + i / 8
      const yaw = (i % 2 ? 1 : -1) * (0.49 + random() * 0.89) + Math.cos(angle) * 0.74
      const pitch = 0.11 + random() * 1.13
      const roll = 0.94 * Math.sin(7 * yaw) + 0.7 * (random() - 0.5)
      const q = rotate(yaw, pitch, roll)
      const tip = new V(startX * progress, startY * progress - 0.144 * progress ** 2, u + 0.261 * progress)
      const size = 0.158 + 0.143 * random()
      const k = p.length / 3
      // Keep the dense leaf count. Spend the midrib geometry where
      // it reads, on the four exposed leaves at the end of each shoot.
      const sections = i < 3 ? 1 : 2
      for (let n = 0; n <= sections; n++) {
        const x = n / sections - 0.5
        for (const v of [0, 1]) {
          const pos = new V(x * size, -(0.53 * x * x + 0.052 * v) * size, v * size * 1.1)
          pos.rotateByQuaternionToRef(q, pos)
          p.push(pos.x + tip.x, pos.y + tip.y, pos.z + tip.z)
          uv.push(n / sections, v)
        }
        if (n) {
          const at = k + (n - 1) * 2
          idx.push(at, at + 2, at + 1, at + 1, at + 2, at + 3)
        }
      }
    }
  }
  VertexData.ComputeNormals(p, idx, normals)
  const mesh = new Mesh('maple crowns', scene),
    data = new VertexData()
  Object.assign(data, { positions: p, indices: idx, normals, uvs: uv })
  data.applyToMesh(mesh)
  return mesh
}

function tree(face: Face, parts: Branches, random: Rng, large: boolean, framing: boolean) {
  const { wood, leaves } = parts
  const base = face.point((random() - 0.5) * 1.13, WALL_HEIGHT - 0.18, -0.71 - random() * 0.63)
  // Old spreading trees lean out into a light well. Younger saplings
  // have a narrow upright leader. A broken crown retains the lee side.
  const form = random()
  const column = !framing && form < 0.17,
    broken = !framing && form > 0.77
  const color = column ? 0x564b42 : palette(bark, random)
  const size = (framing ? 1 : large ? 1.07 : 0.819) * (0.93 + random() * 0.28)
  const bare = broken && random() < 0.27 && !large
  const pigment = framing ? russet : column ? straw : random() < 0.62 ? russet : copper
  leaves.slot = pigment === copper ? 3 : 2
  const vector = (a: number, e: number, r: number) =>
    new V(Math.sin(a) * Math.cos(e) * r, Math.sin(e) * r, Math.cos(a) * Math.cos(e) * r)
  const link = (a: V, b: V, r: number, tint = color) => {
    const span = b.subtract(a)
    // Bury each tapered joint in its parent. The overlapping fibres keep
    // cracks out of the moon silhouette when the camera passes underneath.
    wood.link(a.subtract(span.scale(0.089)), b.add(span.scale(0.046)), r, tint)
  }
  const trunk = new V(base.x, base.y, base.z)
  const angle = face.yaw + random() * 1.82 - 0.91
  const lean = column ? 1.36 : broken ? 0.94 : 1.087
  const knee = trunk.add(vector(angle, lean, (column ? 1.27 : 1.12) * size))
  const crook = knee.add(vector(angle + 2.31, 1.29, (column ? 0.83 : 0.59) * size))
  const fork = crook.add(vector(angle - 0.43, column ? 1.52 : 1.19, (column ? 2.06 : broken ? 0.73 : 1.13) * size))
  const girth = (column ? 0.288 : broken ? 0.467 : framing ? 0.54 : 0.453) * size
  for (let j = 0; j < 5; j++) {
    const yaw = angle + (turn * j) / 5
    const tip = trunk.add(vector(yaw, 0.164, (0.54 + random() * 0.39) * size))
    link(V.Lerp(trunk, knee, 0.58), tip, girth * 0.61)
  }
  link(trunk, knee, girth)
  link(knee, crook, girth * 0.82)
  link(crook, fork, girth * 0.59)
  const branches = column ? 8 : large || framing ? 9 : 7
  for (let j = 0; j < branches; j++) {
    const turnAngle = angle + 2.39996 * j + 0.42 * random()
    const up = j / (branches - 1)
    const yaw = turnAngle + 0.24 * (random() - 0.5)
    const start = up < 0.29 ? V.Lerp(knee, crook, up / 0.29) : V.Lerp(crook, fork, (up - 0.29) / 0.71)
    const lead = (column ? 0.58 : 0.145) + up * (column ? 0.55 : 0.69) + 0.26 * random()
    const length = size * (1.19 + random() * 0.74) * (column ? 0.64 : 0.92) * (1 - 0.21 * up)
    const elbow = start.add(vector(yaw, lead, length * 0.49))
    const outside = elbow.add(vector(yaw + 0.76 * random() - 0.38, lead + 0.25, length * 0.41))
    link(start, elbow, girth * (0.473 - 0.224 * up))
    link(elbow, outside, girth * (0.277 - 0.111 * up))
    const snag = broken && j % 3 === 1
    // Shoots also bud from the crooks of mature limbs. A darker
    // inner crown links the terminal sprays and shades the trunk.
    if (!bare && !snag) {
      const sizeIn = size * (0.86 + random() * 0.27)
      const q = rotate(yaw + 0.53, -0.36 - 0.21 * up, random() - 0.5)
      leaves.add(elbow, sizeIn * 1.32, sizeIn, sizeIn, palette(copper, random), q)
    }
    for (const side of [-1, 1]) {
      const a = yaw + side * (0.25 + 0.66 * random())
      const b = outside.add(vector(a, lead + 0.11 * random(), length * (snag ? 0.19 : 0.41)))
      link(outside, b, girth * 0.135)
      if (snag) continue
      for (let k = -1; k <= 1; k++) {
        const direction = a + k * 0.72 + 0.31 * (random() - 0.5)
        const tilt = (column ? 0.49 : 0.07) + 0.61 * up + 0.51 * random()
        const scale = size * (column ? 0.955 : 1.14) * (0.77 + 0.57 * random())
        const tail = b.add(vector(direction, tilt, 0.842 * scale))
        link(b, tail, 0.024 * size)
        if (bare || random() > (broken ? 0.78 : 0.965)) continue
        const foliage = up > 0.78 && pigment === russet ? copper : pigment
        leaves.add(
          V.Lerp(b, tail, 0.071),
          scale * (column ? 1.13 : 1.47),
          scale,
          scale,
          palette(foliage, random),
          rotate(direction, 0.21 - tilt, random() * 1.14 - 0.57),
        )
        for (const sign of [-1, 1]) {
          const tip = rotate(direction + sign * 0.81, 0.41 - tilt, sign * 0.37)
          const hinge = V.Lerp(b, tail, 0.39)
          link(hinge, hinge.add(new V(0, 0, 0.38 * scale).applyRotationQuaternionInPlace(tip)), 0.011 * size)
        }
      }
    }
  }
}

/** Grow in broken parapets, never in walkable squares. Prefer light wells,
 * damp piers at the edge of a plaza and one side of the opening vista. */
export function grove(
  scene: Scene,
  light: Lighting,
  faces: Face[],
  taken: Set<number>,
  seed: number,
  towers: Set<number>,
) {
  const random = rng(seed ^ 0x719da)
  const wood = new Batch(
    CreateCylinder(
      'cracked trunks',
      { height: 1, diameterTop: 0.58, diameterBottom: 1, tessellation: 6, cap: Mesh.NO_CAP },
      scene,
    ),
    light.surface('wood'),
    3584,
  )
  wood.slot = 2
  const leaves = new Batch(shoot(scene), light.surface('foliage'), 1152)
  const plots: Vec3[] = []
  const choices = []
  const start = light.spawn,
    dx = Math.sin(start.yaw),
    dz = Math.cos(start.yaw)
  for (const f of faces) {
    // A tower occupies its whole footing, including rear and side faces.
    if (towers.has(f.wall)) continue
    const p = f.point(0, 0, -0.76)
    const x = p.x - start.x,
      z = p.z - start.z
    const depth = x * dx + z * dz + 3.88
    const side = x * dz - z * dx - 0.86
    // A tree behind the player at spawn can grow directly across the
    // moon when the player backs along the same lane. Protect that
    // whole arc. Let shorter trees frame the base of the distant spire.
    const front = Math.max(0, depth - 7.4),
      back = Math.min(30, depth + 15.8)
    if (front < back && side + 0.305 * front < 3.83 && side + 0.305 * back > -3.83) continue
    if (depth > 0 && depth < 36 && Math.abs(side - 0.158 * depth) < (depth < 21 ? 3.14 : 2.18)) continue
    if (taken.has(f.wall) && f.plaza >= 0) continue
    const lit = light.lamps.some((l) => distanceSq(l, p) < 9)
    const first = depth >= 5 && depth <= 15 && Math.abs(side) > 4 && Math.abs(side) < 10
    const framing = depth > 20 && depth < 36 && side / depth > -0.069 && side / depth < 0.124
    const weight =
      random() -
      (first ? 1.36 : 0) -
      (framing ? 1.76 : 0) -
      (lit ? 0.57 : 0) -
      (f.plaza >= 0 ? 0.39 : 0) +
      (taken.has(f.wall) ? 0.6 : 0)
    choices.push({ f, p, weight, first, framing })
  }
  choices.sort((a, b) => a.weight - b.weight)
  for (const { f, p, first, framing } of choices) {
    if (plots.some((q) => distanceSq(p, q) < 11.7 ** 2)) continue
    plots.push(p)
    tree(f, { wood, leaves }, rng(seed ^ Math.imul(0x6ad721, f.wall)), first || f.plaza >= 0, framing)
    if (plots.length >= 19) break
  }
  // Fan ivy out from a damp joint in the walk. Steeper shoots catch
  // a little sky, others lie flat on the stone and pick up the moss.
  // The third atlas quadrant has its own path in the foliage shader.
  leaves.slot = 4
  for (const { f, key, u, setback, size, worn } of copingJoints(faces, seed)) {
    if (!worn || towers.has(f.wall)) continue
    const root = f.point(u, WALL_HEIGHT + .029, -setback)
    const growth = rng(key ^ 0x42f9a5)
    if (growth() < .18 || !keepsVista(start, root, 1.34, WALL_HEIGHT + .85)) continue
    const yaw = f.yaw + (growth() < .5 ? Math.PI : 0)
    const spread = growth() > .43 ? 3 : 2
    for (let i = 0; i < spread; i++) {
      const turn = yaw + 2.437 * i + .51 * growth()
      const length = (.59 + .29 * growth()) * size
      const pitch = i === 0 ? -.48 - .23 * growth() : -.12 - .15 * growth()
      leaves.add(root, length * 1.18, length * .84, length, i ? 0x93a47c : 0xa7ad83,
        rotate(turn, pitch, .27 * growth() - .13))
      const tip = new V(0, 0, length * .87).applyRotationQuaternionInPlace(rotate(turn, pitch, 0))
      wood.link(root, tip.addInPlaceFromFloats(root.x, root.y, root.z), .026, 0x4b3e2a)
    }
  }
  for (const b of [wood, leaves]) {
    b.flush()
    light.cast(b.mesh)
  }
  return [wood, leaves]
}
