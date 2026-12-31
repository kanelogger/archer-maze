import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { CELL, SIZE, WALL_HEIGHT as H } from '../config/balance'
import { center } from '../core/maze'
import { visibleFaces, standards as bannerFaces, type Face } from '../core/Courtyard'
import { forward, rng } from '../core/math'
import type { Maze, Rng, Vec2, Vec3 } from '../core/types'
import { Batch } from './Batch'
import { linen } from './Standard'
import { cullRuins } from './RuinsVisibility'
import { lampGlass, lampMount } from './Air'
import { buildLandmarks, type Landmark } from './Landmarks'
import type { Lighting } from './Lighting'
import { castleBearing, moonDirection } from './Sky'
import { copingJoints, windrow } from './Stonework'

type XYZ = [number, number, number]
const turn = Math.PI * 2
const spin = Quaternion.RotationYawPitchRoll
const white = 0xffffff
const darkIron = 0x23262c,
  burnished = 0xae7839,
  timber = 0x60371f

function geometry(scene: Scene, name: string, positions: number[], indices: number[], uvs: number[]) {
  const mesh = new Mesh(name, scene)
  const data = new VertexData()
  const normals: number[] = []
  VertexData.ComputeNormals(positions, indices, normals)
  data.normals = normals
  data.positions = positions
  data.indices = indices
  data.uvs = uvs
  data.applyToMesh(mesh)
  return mesh
}

// A solid dressed stone. Both broad faces and the two returns have broken
// arrises, so turning a block end-on also changes the silhouette. The bevel
// varies in depth around the footprint to suggest a chipped upper corner.
export function masonry(scene: Scene, name = 'masonry') {
  // x, z, lower and upper shoulder heights, crown inset. The bearing
  // faces extend almost to the arris. Deep, symmetric bevels on a tall
  // corner block otherwise read as a stack of floating boulders.
  const outline = [
    [-0.5, -0.454, -0.418, 0.477, 0.025],
    [-0.496, 0.425, -0.471, 0.436, 0.037],
    [-0.461, 0.5, -0.454, 0.481, 0.016],
    [0.425, 0.494, -0.428, 0.387, 0.072],
    [0.497, 0.411, -0.478, 0.342, 0.058],
    [0.5, -0.466, -0.445, 0.461, 0.018],
    [0.444, -0.5, -0.423, 0.458, 0.029],
    [-0.435, -0.495, -0.468, 0.442, 0.021],
  ]
  const positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = []
  const face = (...verts: XYZ[]) => {
    const start = positions.length / 3
    for (const [x, y, z] of verts) {
      positions.push(x, y, z)
      uvs.push(x + 0.5, z + 0.5)
    }
    for (let i = 2; i < verts.length; i++) indices.push(start, start + i - 1, start + i)
  }
  // Keep the full chipped silhouette. The flat contact faces only need
  // four corners each, with triangular facets across the broken arrises.
  const lower = outline.map(([x, z, lo]): XYZ => [x, lo, z])
  const upper = outline.map(([x, z, , hi]): XYZ => [x, hi, z])
  const cap = (height: number) => [0, 2, 4, 6].map((i): XYZ => {
    const [, , lo, , wear] = outline[i]
    const [x2, z2] = outline[(i + 7) % 8]
    const inset = height > 0 ? 0.5 - wear : 0.407 - lo * 0.16
    return [Math.sign(x2) * inset, height, Math.sign(z2) * inset]
  })
  const base = cap(-0.5)
  const crown = cap(0.5)
  face(...base)
  for (let j = 0; j < 4; j++) {
    const i = 2 * j, next = (j + 1) % 4, end = 2 * next
    face(base[j], lower[i], lower[i + 1], base[next])
    face(base[next], lower[i + 1], lower[end])
    face(lower[i], upper[i], upper[i + 1], lower[i + 1])
    face(lower[i + 1], upper[i + 1], upper[end], lower[end])
    face(upper[i], crown[j], crown[next], upper[i + 1])
    face(upper[i + 1], crown[next], upper[end])
  }
  face(...crown.reverse())
  return geometry(scene, name, positions, indices, uvs)
}

// The many narrow ribs of the arcade are dressed on two faces. Keep
// the chips at the front and back of each stone, with flat bearing
// surfaces in between. 28 triangles instead of a rubble block's 44.
export function dressedStone(scene: Scene) {
  const positions: number[] = [], indices: number[] = [], uvs: number[] = []
  const quad = (a: XYZ, b: XYZ, c: XYZ, d: XYZ) => {
    const k = positions.length / 3
    for (const p of [a, b, c, d]) {
      positions.push(...p)
      uvs.push(p[0] + .5, p[1] + .5)
    }
    indices.push(k, k + 1, k + 2, k, k + 2, k + 3)
  }
  // Clockwise around the outward-facing cut. Give each corner a
  // separate loss of width, height and depth on either face.
  const rings: XYZ[][] = [
    [[-.441,-.457,-.5],[.462,-.475,-.5],[.426,.413,-.494],[-.471,.476,-.5]],
    [[-.499,-.5,-.43],[.493,-.498,-.442],[.5,.498,-.37],[-.5,.49,-.45]],
    [[-.493,-.491,.419],[.5,-.5,.353],[.492,.495,.433],[-.498,.5,.387]],
    [[-.474,-.441,.5],[.427,-.399,.493],[.466,.474,.499],[-.432,.427,.5]],
  ]
  const [a,b,c,d] = rings[0]
  const [e,f,g,h] = rings[3]
  quad(a, b, c, d)
  quad(e, h, g, f)
  for (let k = 1; k < rings.length; k++) {
    const lo = rings[k - 1], hi = rings[k]
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) % 4
      quad(lo[i], hi[i], hi[next], lo[next])
    }
  }
  return geometry(scene, 'abbey limestone', positions, indices, uvs)
}

// Build strips with their fronts facing local +Z, including continuous UVs.
export function drape(
  scene: Scene,
  name: string,
  cols: number,
  rows: number,
  sample: (u: number, v: number) => XYZ,
) {
  const positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = []
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= cols; i++) {
      const u = i / cols,
        v = j / rows
      const k = positions.length / 3
      positions.push(...sample(u, v))
      uvs.push(u, v)
      if (i < cols && j < rows) indices.push(k, k + cols + 1, k + 1, k + 1, k + cols + 1, k + cols + 2)
    }
  }
  return geometry(scene, name, positions, indices, uvs)
}

// The top edge grows back over the capstone. Lower tendrils hang closer to
// the wall, while the broad band of foliage rolls outward over its lip.
export function vineSurface(u: number, v: number): XYZ {
  const drape = 0.065 + 0.083 * Math.min(1, v * 1.86) - 0.203 * Math.max(0, 5 * v - 4)
  const ripple = 0.018 * Math.cos(24 * u + 3.8 * v) + 0.008 * Math.sin(36 * u - 8.6 * v)
  return [u - 0.5, v - 0.5, drape + ripple]
}

// A woody runner at the coping feeds two ranks of leaves and three
// trailing stems. Each leaf uses the full ivy quadrant of botanicals.webp.
// Its petiole starts exactly at a node on the stem, even after mirroring.
function climbingIvy(scene: Scene) {
  const p: number[] = [], indices: number[] = [], uv: number[] = []
  const grow = rng(0x53d24)
  const pair = (k: number) => indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3)
  function blade(node: XYZ, length: number, tilt: number, out: number, folded = true) {
    const [u, v, z] = node
    const start = p.length / 3
    const sn = Math.sin(tilt), cs = Math.cos(tilt)
    const curl = folded ? .083 + grow() * .119 : 0
    const roll = (grow() - .5) * .384
    const width = length * (.648 + .456 * grow())
    const mirror = grow() < .5 ? -1 : 1
    for (const x of folded ? [-.5, 0, .5] : [-.5, .5]) {
      for (const y of [0, 1]) {
        const across = (x - .025 * mirror) * width
        const down = (y - .052) * length
        const lift = down * out + across * roll - length * 4 * curl * x * x
        p.push(u + cs * across + sn * down, .5 - v - 2 * (cs * down - sn * across), Math.min(.133, z + lift))
        uv.push(x * mirror + .5, y)
      }
    }
    pair(start)
    if (folded) pair(start + 2)
  }
  function stem(nodes: XYZ[], thick: number) {
    // A continuous, tapering ribbon. Bisect each bend so the cut ends
    // of consecutive segments cannot separate above the coping.
    for (let i = 0; i < nodes.length; i++) {
      const [x, v, z] = nodes[i]
      const a = nodes[Math.max(0, i - 1)], b = nodes[Math.min(i + 1, nodes.length - 1)]
      const dx = b[0] - a[0], dy = (b[1] - a[1]) * .5
      const r = thick * (1 - .41 * i / nodes.length) / Math.hypot(dx, dy)
      const k = p.length / 3
      for (const side of [-1, 1]) {
        p.push(x + side * dy * r, .5 - v + side * 2 * dx * r, z)
        // Petiole centre in the original 627 px square, y=1189..1211.
        uv.push(.528 + side * .005, i % 2 ? .069 : .101)
      }
      if (i) pair(k - 2)
    }
  }
  const nodes: XYZ[] = []
  for (let i = 0; i < 12; i++) {
    const u = (i + .5 + .42 * (grow() - .5)) / 12 - .5
    const v = .173 + .054 * Math.sin(i * 1.78) + .066 * (grow() - .5)
    const node: XYZ = [u, v, .114 + .007 * Math.cos(i * 1.93)]
    nodes.push(node)
    const tilt = (grow() < .5 ? -1 : 1) * (.36 + .91 * grow())
    // Keep the folded profile on exposed blades. The shaded rank lies
    // flatter against the masonry and needs only a single pair of facets.
    blade(node, .069 + .042 * grow(), tilt, .24)
    blade(node, .09 + .046 * grow(), -tilt * .76, -.19, false)
  }
  stem(nodes, .00267)
  for (const [root, dir, count] of [[1, 1, 5], [6, -1, 3], [10, 1, 4]]) {
    let node = nodes[root]
    const trail = [node]
    for (let i = 0; i < count; i++) {
      const left = i % 2 ? 1 : -1
      const size = (.074 + .026 * grow()) * (1 - i * .074)
      const next: XYZ = [
        node[0] + .029 * Math.sin(2.4 * i + root) + dir * .008,
        node[1] + .111 + .042 * grow(),
        node[2] - .008 - .006 * grow(),
      ]
      trail.push(next)
      blade(next, size, left * (.32 + grow() * .75), .21 + .334 * grow())
      node = next
    }
    stem(trail, .00218)
  }
  return geometry(scene, 'ivy', p, indices, uv)
}

// Sample the triangulated cloth rather than the ideal continuous ripple.
// A strip interpolated directly from the formula can disappear under a fold.
function onStandard(u: number, v: number): XYZ {
  const x = Math.min(31, Math.floor(u * 32)),
    y = Math.min(6, Math.floor(v * 7))
  const s = u * 32 - x,
    t = v * 7 - y
  const corners = [
    linen(x / 32, y / 7),
    linen((x + 1) / 32, y / 7),
    linen(x / 32, (y + 1) / 7),
    linen((x + 1) / 32, (y + 1) / 7),
  ]
  const weight = s + t <= 1 ? [1 - s - t, s, t, 0] : [0, 1 - t, 1 - s, s + t - 1]
  const coord = (i: number) => corners.reduce((total, p, k) => total + p[i] * weight[k], 0)
  return [coord(0), coord(1), coord(2)]
}

function embroidery(scene: Scene, plaza: number) {
  const positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = []
  function thread(u: number, v: number, endU: number, endV: number, width: number) {
    const dx = endU - u,
      dy = (endV - v) * 2
    const length = Math.hypot(dx, dy)
    const n = Math.ceil(length * 64)
    const front = positions.length / 3
    for (let j = 0; j <= n; j++) {
      for (const side of [-1, 1]) {
        const x = u + (j * dx) / n - (width * side * dy) / length
        const y = v + ((j * dy) / n + (width * side * dx) / length) / 2
        const [a, b, z] = onStandard(x, y)
        positions.push(a, b, z + 0.0048)
        uvs.push(x, y)
      }
      const k = front + j * 2
      if (j !== n) indices.push(k, k + 1, k + 2, k + 2, k + 1, k + 3)
    }
  }
  for (const side of [0.04, 0.96]) thread(side, 0.05, side, 1, 0.009)
  for (const edge of [0.05, 0.925]) thread(0.04, edge, 0.96, edge, 0.011)
  function line(points: number[][], width: number) {
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1],
        [a, b] = points[i]
      thread(0.5 + x, 0.56 + y * 0.5, 0.5 + a, 0.56 + b * 0.5, width)
    }
  }
  if (plaza === 1) {
    // A double set of antlers, worked in gold thread on a green field.
    for (const side of [-1, 1]) {
      const path = (nodes: number[][]) => nodes.map(([u, v]) => [side * u, v])
      line(
        path([
          [0, -0.36],
          [0.096, -0.17],
          [0.118, 0.022],
          [0, -0.05],
        ]),
        0.014,
      )
      line(
        path([
          [0.11, -0.008],
          [0.24, 0.034],
          [0.31, 0.16],
          [0.299, 0.31],
        ]),
        0.016,
      )
      line(
        path([
          [0.191, 0.031],
          [0.153, 0.177],
          [0.18, 0.308],
        ]),
        0.012,
      )
      line(
        path([
          [0.29, 0.111],
          [0.207, 0.19],
          [0.223, 0.257],
        ]),
        0.009,
      )
      line(
        path([
          [0.096, -0.17],
          [0.046, -0.091],
        ]),
        0.009,
      )
    }
  } else if (plaza === 2) {
    // A crescent enclosing a four-pointed star.
    for (const radius of [0.31, 0.19]) {
      const moon: number[][] = []
      for (let j = 0; j <= 18; j++) {
        const u = (j * Math.PI) / 18
        moon.push([0.03 - radius * Math.sin(u), 0.33 * Math.cos(u)])
      }
      line(moon, 0.014)
    }
    for (let k = 0; k < 4; k++) {
      const u = (k * Math.PI) / 2
      line(
        [
          [0.156 + 0.12 * Math.cos(u), 0.12 * Math.sin(u)],
          [0.156, 0],
        ],
        0.016,
      )
    }
  } else
    for (let i = 0; i < 12; i++) {
      const a = (i * turn) / 12
      const x = Math.sin(a),
        y = Math.cos(a)
      const r = i % 3 ? 0.238 : 0.36
      thread(0.5 + x * 0.12, 0.56 + y * 0.06, 0.5 + x * r, 0.56 + (y * r) / 2, 0.012)
      const b = a + turn / 12
      thread(0.5 + x * 0.11, 0.56 + y * 0.055, 0.5 + Math.sin(b) * 0.11, 0.56 + Math.cos(b) * 0.055, 0.014)
    }
  return geometry(scene, 'needlework', positions, indices, uvs)
}

function grass(scene: Scene, random: Rng) {
  const vertices: number[] = [],
    indices: number[] = [],
    uvs: number[] = []
  for (let i = 0; i < 8; i++) {
    const a = i * 2.4
    const h = 0.44 + random() * 0.56
    const stem = (r: number, y: number, x: number) => {
      vertices.push(r * Math.sin(a) + x * Math.cos(a), y * h, r * Math.cos(a) - x * Math.sin(a))
      uvs.push(x < 0 ? 0 : 1, y)
    }
    const k = vertices.length / 3
    stem(0.1, 0, -0.065)
    stem(0.1, 0, 0.065)
    // Alternate straight fine blades with folded ones, retaining the
    // same seeded heights and spread around each clump.
    if (i % 2) {
      stem(0.22 + 0.24 * random(), 1, 0.04)
      indices.push(k, k + 2, k + 1)
      continue
    }
    stem(0.19, 0.67, -0.04)
    stem(0.19, 0.67, 0.04)
    stem(0.22 + 0.24 * random(), 1, 0.04)
    indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3, k + 2, k + 4, k + 3)
  }
  return geometry(scene, 'wild grass', vertices, indices, uvs)
}

// An irregular hexagonal footprint and a tilted three-point crown. The
// shared vertices round the light at the rim without extra subdivisions.
function pebble(scene: Scene, name: string) {
  const vertices = [
    0.5, -0.42, 0, 0.29, -0.45, 0.37, -0.19, -0.5, 0.46, -0.48, -0.39, -0.06, -0.18, -0.42, -0.42, 0.24, -0.5,
    -0.4, 0.29, 0.28, 0.15, -0.26, 0.45, 0.09, 0.04, 0.36, -0.24,
  ]
  const indices = [6, 7, 8],
    uvs: number[] = []
  for (let i = 0; i < vertices.length; i += 3) uvs.push(vertices[i] + 0.5, vertices[i + 2] + 0.5)
  for (let j = 0; j < 3; j++) {
    const i = 2 * j,
      top = 6 + j,
      next = 6 + ((j + 1) % 3)
    indices.push(i, i + 1, top, i + 1, (i + 2) % 6, next, i + 1, next, top)
  }
  // The gravel's bottom fan lies below the supporting slab. The moss
  // can wrap around an exposed arris, so retain its underside.
  if (name !== 'gravel') for (let j = 2; j < 6; j++) indices.push(j, j - 1, 0)
  return geometry(scene, name, vertices, indices, uvs)
}

function beacons(faces: Face[], spawn: Vec2 & { yaw: number }, random: Rng) {
  const selected = new Set<Face>()
  const occupied = new Set<number>()
  const place = (f: Face) => {
    selected.add(f)
    for (const delta of [0, 1, -1, SIZE, -SIZE]) occupied.add(f.cell + delta)
  }
  // Frame the opening lane with offset pools of light, then distribute
  // beacons throughout the maze, leaving a gap between adjacent cells.
  const look = forward(spawn.yaw)
  for (const side of [1, -1]) {
    let best: Face | undefined,
      error = Infinity
    for (const f of faces) {
      if (occupied.has(f.cell)) continue
      const { x, z } = f.point(0, 0, 0)
      const ahead = (x - spawn.x) * look.x + (z - spawn.z) * look.z
      const across = (x - spawn.x) * look.z - (z - spawn.z) * look.x
      if (ahead < -0.1 || ahead > 16 || Math.abs(across - (side * CELL) / 2) > 0.1) continue
      const score = Math.abs(ahead - (side > 0 ? CELL : CELL * 2))
      if (score < error) {
        best = f
        error = score
      }
    }
    if (best) place(best)
  }
  const budget = 76 + Math.floor(random() * 9)
  const candidates = [...faces]
  while (candidates.length && selected.size < budget) {
    const i = Math.floor(random() * candidates.length)
    const candidate = candidates[i]
    candidates[i] = candidates[candidates.length - 1]
    candidates.pop()
    if (!occupied.has(candidate.cell)) place(candidate)
  }
  return selected
}

// Each side of a plaza already has a standard. Replace one of its broken
// piers, preferring a centred view across the square and an open approach.
// The opening moon and the distant castle have priority over both.
export function landmarkSites(maze: Maze, spawn: Vec2 & { yaw: number }, faces = visibleFaces(maze)) {
  const standards = bannerFaces(faces)
  const look = forward(spawn.yaw)
  const moon = moonDirection(spawn.yaw)
  const castle = forward(castleBearing(spawn.yaw))
  const sites: Landmark[] = []
  for (const [plaza, tile] of maze.plazas.entries()) {
    const courtyard = center(tile)
    let chosen: Face | undefined
    let best = -Infinity
    for (const f of standards) {
      if (f.plaza !== plaza || sites.some((s) => s.wall === f.wall)) continue
      const { x, z } = center(f.wall)
      const dx = x - spawn.x + 4 * look.x - 0.86 * look.z
      const dz = z - spawn.z + 4 * look.z + 0.86 * look.x
      const covers = (dir: Vec2) =>
        dx * dir.x + dz * dir.z > 0 && Math.abs(dx * dir.z - dz * dir.x) < 2.35 + Math.hypot(dx, dz) * 0.1
      const face = forward(f.yaw)
      const normal = Math.round(face.x) + Math.round(face.z) * SIZE
      const side = Math.round(face.z) - Math.round(face.x) * SIZE
      const entry = tile + 2 * normal
      const centred = x === courtyard.x || z === courtyard.z
      const score =
        (centred ? 3 : 0) -
        maze.walls[entry - side] -
        maze.walls[entry + side] -
        (covers(moon) || covers(castle) ? 10 : 0)
      if (score > best) {
        chosen = f
        best = score
      }
    }
    if (chosen) sites.push({ plaza, wall: chosen.wall, yaw: chosen.yaw })
  }
  return sites
}

export function buildRuins(scene: Scene, maze: Maze, glow: GlowLayer, seed: number, light: Lighting): void {
  const random = rng(seed ^ 0xd015)
  const extent = CELL * SIZE
  const ground = new Batch(CreateGround('courtyard', {}, scene), light.surface('paving'), 1)
  ground.add({ x: extent / 2, y: 0, z: extent / 2 }, extent, 1, extent, white)
  ground.flush()

  const edge = light.surface('edge'),
    leaf = light.surface('leaf')
  const iron = light.surface('iron'),
    brass = light.surface('brass')
  const walls = new Batch(CreateBox('walls', {}, scene), light.surface('wall'), 192)
  const wallIndex = new Uint16Array(maze.walls.length)
  const fixtures = new Float32Array((maze.walls.length - maze.open.length) * 4)
  const stones = new Batch(masonry(scene), edge, 4864)
  const gravel = new Batch(pebble(scene, 'gravel'), edge, 4864)
  const green = new Batch(pebble(scene, 'moss'), leaf, 4256)
  const tufts = new Batch(grass(scene, random), leaf, 1536)
  const ivy = new Batch(climbingIvy(scene), light.surface('foliage'), 480)
  ivy.slot = 4
  const cloth = light.surface('banner')
  const flags = new Batch(drape(scene, 'flags', 32, 7, linen), cloth, 16)
  const stitching = maze.plazas.map((_, i) => new Batch(embroidery(scene, i), cloth, 4))
  const oak = new Batch(CreateBox('lantern oak', {}, scene), light.surface('wood'), 128)
  const cage = new Batch(CreateBox('lantern iron', {}, scene), iron, 2880)
  const rivets = new Batch(
    CreateCylinder('lantern brass', { height: 1, tessellation: 9 }, scene),
    brass,
    1792,
  )
  const roofs = new Batch(
    CreateCylinder('lantern hood', { height: 1, diameterTop: 0.26, tessellation: 16 }, scene),
    iron,
    192,
  )
  const rings = new Batch(
    CreateTorus('hangers', { diameter: 0.073, thickness: 0.012, tessellation: 7 }, scene),
    brass,
    96,
  )
  const bulbs = new Batch(
    CreateCylinder('lamps', { height: 1, tessellation: 24 }, scene),
    lampGlass(scene),
    96,
  )

  // Every lantern stays within the shoulder camera's safety margin. The
  // light probe sits just beyond its cage, so it can illuminate the wall.
  function lantern({ wall, point, yaw }: Face, u: number) {
    const y = 2.34 + random() * 0.22
    // One entry per wall face, in +Z, +X, -Z, -X order. Pack two
    // millimetre coordinates into the exact integer range of a float32.
    // Zero denotes a bare face. No extra mesh or lighting pass is required.
    const side = (Math.round((2 * yaw) / Math.PI) + 4) % 4
    fixtures[4 * wallIndex[wall] + side] = Math.round((u + CELL / 2) * 1000) * 4096 + Math.round(y * 1000)
    const q = spin(yaw, 0, 0)
    const at = (dy: number, d = 0.119) => point(u, y + dy, d)
    const probe=at(0,lampMount.emitterDepth)
    light.lanterns?.register(probe,4*wallIndex[wall]+side)
    light.lamps.push(probe)
    oak.add(at(lampMount.rise, 0.017), lampMount.width, lampMount.height, 0.053, 0x472d22, q)
    cage.add(at(0.371, 0.095), 0.041, 0.034, 0.19, darkIron, q)
    cage.link(at(0.294, 0.031), at(0.371, 0.112), 0.026, darkIron)
    rings.add(at(0.344), 1, 1, 1, burnished, spin(yaw, Math.PI / 2, 0))
    roofs.add(at(0.24), 0.218, 0.122, 0.218, darkIron, q)
    rivets.add(at(0.302), 0.056, 0.036, 0.056, burnished, q)
    roofs.add(at(-0.224), 0.194, 0.082, 0.194, darkIron, spin(yaw, Math.PI, 0))
    rivets.add(at(-0.271), 0.047, 0.039, 0.047, burnished, q)
    bulbs.add(at(0,lampMount.glassDepth), 2*lampMount.glassRadius, lampMount.glassHeight, 2*lampMount.glassRadius, white, q)
    rivets.add(at(0.214), 0.179, 0.009, 0.179, burnished, q)
    rivets.add(at(-0.216), 0.149, 0.009, 0.149, burnished, q)
    for (const sign of [-1, 1]) {
      // The studs on the oak backplate and the lips on the flared ends
      // share the existing brass batch and never reach out past the cage.
      const rim = lampMount.rise + sign * (lampMount.height / 2 - 0.014)
      cage.add(at(rim, 0.044), lampMount.width + 0.009, 0.024, 0.022, 0x302c28, q)
      cage.add(point(u + sign * 0.079, y + lampMount.rise, 0.045), 0.012, 0.838, 0.011, darkIron, q)
      for (const offset of [-0.053, 0.053]) {
        rivets.add(
          point(u + offset, y + lampMount.rise + sign * 0.391, 0.047),
          0.023,
          0.014,
          0.023,
          burnished,
          spin(yaw, Math.PI / 2, 0),
        )
      }
      rivets.add(at(sign * 0.194), 0.213, 0.011, 0.213, 0x996029, q)
      rivets.add(at(sign * 0.177), 0.2, 0.023, 0.2, burnished, q)
      rivets.add(at(sign * 0.161), 0.192, 0.009, 0.192, 0x4a382e, q)
      cage.add(at(sign * 0.282, 0.05), 0.182, 0.048, 0.035, darkIron, q)
      for (const offset of [-0.057, 0.057]) {
        rivets.add(
          point(u + offset, y + sign * 0.282, 0.07),
          0.016,
          0.012,
          0.016,
          burnished,
          spin(yaw, Math.PI / 2, 0),
        )
      }
    }
    const spoke = (theta: number, dy: number) =>
      point(u + 0.087 * Math.sin(theta), y + dy, 0.119 + 0.087 * Math.cos(theta))
    for (let j = 0; j < 6; j++) {
      const theta = (turn * j) / 6
      cage.add(spoke(theta, 0), 0.012, 0.33, 0.012, darkIron, spin(yaw + theta, 0, 0))
      // A shallow pointed arch spans each pair of adjacent bars.
      const tip = spoke(theta + turn / 12, 0.153)
      cage.link(spoke(theta, 0.099), tip, 0.007, darkIron)
      cage.link(tip, spoke(theta + turn / 6, 0.099), 0.007, darkIron)
      // Three shorter forged braces hold the glass above the oil cup.
      if (j % 2) continue
      const foot = spoke(theta + turn / 12, -0.16)
      cage.link(spoke(theta, -0.122), foot, 0.006, darkIron)
      cage.link(foot, spoke(theta + turn / 6, -0.122), 0.006, darkIron)
    }
  }

  const standards = [0x83212f, 0x125d56, 0x4e295b]
  const towers = new Set<number>()
  const faces = visibleFaces(maze)
  const landmarks = landmarkSites(maze, light.spawn, faces)
  const moon = moonDirection(light.spawn.yaw)
  const castle = forward(castleBearing(light.spawn.yaw))
  // Keep the two skyline landmarks clear from the initial camera position.
  const blocksView = (top: Vec3) => {
    const x = top.x - light.spawn.x,
      z = top.z - light.spawn.z
    return (
      (x * moon.x + z * moon.z > 0 && Math.abs(x * moon.z - z * moon.x) < 2.4) ||
      (x * castle.x + z * castle.z > 0 && Math.abs(x * castle.z - z * castle.x - 0.85) < 2.2)
    )
  }
  let bannerIndex=0
  function monument({ wall, point, plaza, yaw }: Face) {
    const q = spin(yaw, 0, 0)
    const origin = point(0, 2.42, 0.078)
    // Same stable face order as the simulation's bronze plates.
    flags.slot=stitching[plaza].slot=2+bannerIndex++
    flags.add(origin, 0.89, 1.84, 1, standards[plaza], q)
    stitching[plaza].add(origin, 0.89, 1.84, 1, 0xc9a36a, q)
    oak.add(point(0, 3.35, 0.08), 1.11, 0.054, 0.06, timber, q)
    for (const sign of [-1, 1]) {
      cage.add(point(sign * 0.52, 3.35, 0.033), 0.071, 0.123, 0.096, darkIron, q)
      rivets.add(point(sign * 0.52, 3.35, 0.08), 0.089, 0.045, 0.089, burnished, spin(yaw, 0, Math.PI / 2))
    }

    if (towers.has(wall)) return
    towers.add(wall)
    const replaced = landmarks.some((site) => site.wall === wall)
    // Sit the broken pier entirely above the wall and away from the archer's lane.
    let u = random() < 0.5 ? -1.34 : 1.34
    if (blocksView(point(u, H, -0.79))) u = -u
    if (blocksView(point(u, H, -0.79))) return
    let y = H - 0.025
    const layers = 3 + Math.floor(random() * 5)
    for (let j = 0; j < layers; j++) {
      const h = 0.32 + 0.14 * random()
      const size = j === 0 || j === layers - 2 ? 1.03 : 0.8
      // Consume the same wear samples so the other fixtures stay put.
      const angle = spin(yaw + 0.065 * random(), 0, 0.03 * random())
      if (!replaced) stones.add(point(u, y + h / 2, -0.79), size, h, size, white, angle)
      y += h * 0.94
    }
    if (replaced) return
    stones.add(point(u + 0.16, y + 0.03, -0.75), 0.49, 0.4, 0.72, 0xcad1ce, spin(yaw, 0.16, -0.22))
    ivy.add(point(u - 0.06, y - 0.29, -0.445), 0.94, 0.71, 1, 0xadbc94, q)
  }

  let wallCount = 0
  maze.walls.forEach((wall, i) => {
    if (!wall) return
    wallIndex[i] = wallCount++
    // Continuous world-space masonry and weathering cross cell boundaries.
    // Giving each box its own value would leave a straight vertical seam.
    walls.add({ ...center(i), y: H / 2 }, CELL, H, CELL, 0xeaf4ff)
  })

  const lamps = beacons(faces, light.spawn, random)
  const sites = new Set<string>()
  const greens = [0x568148, 0x487246, 0x6f923d, 0x608146, 0x3f6045]
  const ledgeMoss = [0x24392c, 0x32462d, 0x263725, 0x334634, 0x394a2b]
  const lichen = [0x687957, 0x536947, 0x667854, 0x5c7055, 0x74815a]
  const ivyTints = [0x98af89, 0x97986f, 0x819976, 0xb1ad89]
  const dressing = rng(seed ^ 0xbf57)
  const greenTint = () => greens[Math.floor(random() * greens.length)]
  // These beds align with the six broad courses of the masonry texture.
  // The two adjoining runs share one corner, including its capstone.
  const beds = [0.49, 1.11, 1.744, 2.475, 3.205, H - 0.205]
  const corner = 0.39
  const patina = [0xc3cacc, 0xbac7cd, 0xced4cf, 0xabb7bd, 0xd6d4c9]
  function battlement({ point, yaw, wall, cell, plaza }: Face) {
    // Keep a clear silhouette around the three landmarks and their standards.
    if (plaza >= 0 || landmarks.some(site => site.wall === wall)) return
    const wear = rng(seed ^ Math.imul(cell, 0x6d2b79f5) ^ Math.imul(wall, 0x37476139))
    const tint = () => patina[Math.floor(wear() * patina.length)]
    const first = wear() < 0.5 ? -1 : 1
    const count = wear() < 0.36 ? 2 : 1
    for (let j = 0; j < count; j++) {
      const u = (j ? -first : first) * (0.94 + 0.22 * wear())
      // Keep the whole merlon out of the moon and castle sight lines.
      if ([-0.8, 0, 0.8].some(dx => blocksView(point(u + dx, H, -0.56)))) continue
      const depth = -0.51 - 0.085 * wear()
      const rise = 0.25 + wear() * 0.16
      const width = 1.07 + wear() * 0.35
      const yawError = (wear() - 0.5) * 0.08
      stones.add(
        point(u, H + rise / 2 - 0.067, depth), width, rise, 0.71, tint(),
        spin(yaw + yawError, -0.019, 0.06 * (wear() - 0.5)),
      )
      // Some openings are intact, others end at a single weathered stump.
      if (wear() < 0.25) continue
      const top = H + rise - 0.098
      const h = 0.18 + 0.27 * wear()
      const broken = wear() < 0.42
      const x = u + (broken ? 0.19 * first : 0)
      stones.add(
        point(x, top + h / 2, depth), width * (broken ? 0.57 : 0.88), h, 0.62, tint(),
        spin(yaw - yawError, 0.025, (wear() - 0.5) * (broken ? 0.39 : 0.068)),
      )
      if (!broken) {
        stones.add(
          point(x, top + h + 0.065, depth), width, 0.204, 0.74, tint(),
          spin(yaw + yawError, -0.04, 0.049 * (wear() - 0.5)),
        )
      }
      if (wear() < 0.19) {
        const length = 0.49 + wear() * 0.38
        ivy.add(point(x, top + h - length * 0.44, depth + 0.375), 0.91, length, 1, 0x8c9769, spin(yaw, 0, 0.076))
      }
    }
  }
  function quoin({ point, yaw }: Face, side: number, wear: Rng) {
    const tilt = () => (wear() - 0.5) * 0.025
    // The low course carries both returns down to the paving. The
    // coping stones butt into a solid header at the opposite end.
    let lower = -0.014
    for (let row = 0; row < beds.length; row++) {
      const upper = beds[row] + (wear() - 0.5) * 0.037
      // Alternate header and stretcher. Both exposed faces use the same
      // solid, eliminating the double joint where two veneers would meet.
      const short = 0.407 + wear() * 0.139,
        long = 0.651 + wear() * 0.223
      const width = row % 2 ? long : short,
        depth = row % 2 ? short : long
      const proud = 0.046 + wear() * 0.018
      const p = point(side * (CELL / 2 - width / 2 + proud), (lower + upper) / 2, proud - depth / 2)
      const q = spin(yaw + (wear() < 0.5 ? Math.PI : 0) + tilt(), tilt(), tilt())
      stones.add(p, width, upper - lower + 0.017, depth, patina[Math.floor(wear() * patina.length)], q)
      // Scatter small cushions along the mortar bed. Use the same two wear
      // samples for spread and seed, keeping the next stone independent.
      if (wear() < 0.4) {
        const spread = width * (0.48 + wear() * 0.16)
        const growth = rng(Math.floor(wear() * 0x100000000))
        const count = 4 + Math.floor(growth() * 3)
        for (let i = 0; i < count; i++) {
          const t = (i + 0.22 + 0.56 * growth()) / count - 0.5
          const u = side * (CELL / 2 - width * 0.46 + spread * t)
          const size = (0.61 + 0.68 * growth()) * (1 - Math.abs(t) * 0.84)
          const ledge = point(u, upper - 0.012 - growth() * 0.007, proud - 0.012 + 0.009 * growth())
          green.add(
            ledge,
            (spread / count) * size,
            0.029 * size,
            0.055 * size,
            ledgeMoss[Math.floor(growth() * ledgeMoss.length)],
            q.multiply(spin((growth() - 0.5) * 0.54, 0.07 * growth(), 0.13 * (growth() - 0.5))),
          )
        }
      }
      lower = upper
    }
    const depth = corner + 0.083
    const u = side * (CELL / 2 - corner + depth / 2)
    const high = blocksView(point(u, H, 0)) ? 0.041 : 0.045 + wear() * 0.127
    const top = H + high
    stones.add(
      point(u, (lower + top) / 2, -corner + depth / 2),
      depth,
      top - lower + 0.015,
      depth,
      0xd7dedb,
      spin(yaw + (Math.floor(wear() * 4) * Math.PI) / 2, tilt(), tilt()),
    )
  }
  for (const face of faces) {
    const { point, yaw, plaza } = face
    const key = plaza + '/' + yaw
    const banner = plaza >= 0 && !sites.has(key)
    if (banner) {
      sites.add(key)
      monument(face)
    }
    if (lamps.has(face)) lantern(face, banner ? 1.18 : (random() - 0.5) * 1.6)

    // The north/south run owns each corner. Leave room on the east/west
    // runs for the very same coping stone, without overlapping flat tops.
    const tangent = Math.round(Math.cos(yaw)) - SIZE * Math.round(Math.sin(yaw))
    const exposed = (side: number) => maze.walls[face.wall + side * tangent] === 0
    if (!exposed(-1) && !exposed(1)) battlement(face)
    if (Math.abs(tangent) === 1) {
      for (const side of [-1, 1]) {
        if (exposed(side)) quoin(face, side, rng(seed ^ Math.imul(face.wall, 0x1705) ^ side))
      }
    }
    // A dedicated wear stream keeps the placement of lanterns, standards
    // and hanging ivy independent of the masonry detail.
    const wear = rng(seed ^ Math.imul(face.wall, 0x51f9) ^ Math.imul(face.cell, 0x27d4eb2d))
    const crack = 1 + Math.floor(wear() * 6)
    const ridge = 1 + Math.floor(wear() * 5)
    // The footing has its own wear stream. Changing the debris cannot move
    // a sconce, flag or any opening in the coping further down this lane.
    const baseWear = rng(seed ^ Math.imul(face.wall, 0xac31) ^ Math.imul(face.cell, 0x2b109))
    const split = 1 + Math.floor(baseWear() * 6)
    for (const high of [false, true]) {
      const count = high ? 5 : 4
      let left = -CELL / 2 + (high && exposed(-1) ? corner : 0)
      for (let j = 1; j <= count; j++) {
        const right =
          j === count
            ? CELL / 2 - (high && exposed(1) ? corner : 0)
            : CELL * (j / count - 0.5) + (random() - 0.5) * 0.28
        const width = right - left
        const u = (left + right) / 2
        left = right
        const height = (high ? 0.226 : 0.174) + 0.055 * random()
        const pitch = 0.025 * random(),
          roll = (random() - 0.5) * 0.043
        if (!high) {
          if (j !== split) {
            const thick = 0.14 + baseWear() * 0.085
            stones.add(point(u, 0.071, 0), width - 0.008, height, thick, 0xc8d2cd, spin(yaw, pitch, roll))
            continue
          }
          // Two tilted blocks with low fragments nestled in the break.
          const a = width * (0.3 + 0.38 * baseWear())
          const splitU = right - a
          const b = width - a
          stones.add(point(splitU - b / 2, 0.07, 0), b - 0.052, height, 0.216, 0xbfcdc8, spin(yaw, 0.08, -0.091))
          stones.add(point(splitU + a / 2, 0.038, 0), a - 0.058, height, 0.19, 0xaab6b4, spin(yaw, -0.07, 0.13))
          for (let k = -1; k <= 1; k++) {
            const size = 0.139 - Math.abs(k) * 0.037 + 0.032 * baseWear()
            const x = splitU + k * 0.086
            gravel.add(
              point(x, 0.19 * size, 0.082 + 0.036 * baseWear()),
              size, size * 0.73, size * 0.53, patina[Math.floor(baseWear() * patina.length)],
              spin(yaw + (baseWear() - 0.5) * 0.78, 0.13, (baseWear() - 0.5) * 0.56),
            )
          }
          const side = baseWear() > 0.5 ? -1 : 1
          for (let k = 0; k < 3; k++) {
            const x = splitU + side * (0.044 + 0.073 * k)
            const y = (side === -1 ? 0.103 : 0.07) + 0.005 * k + 0.029 * baseWear()
            green.add(
              point(x, y, 0.062),
              0.086 + 0.069 * baseWear(), 0.042 + 0.045 * baseWear(), 0.116,
              ledgeMoss[Math.floor(baseWear() * ledgeMoss.length)], spin(yaw, 0.22, 0.08 * k),
            )
          }
          tufts.add(point(splitU, 0.018, 0.072), 0.24, 0.19 + 0.23 * baseWear(), 0.18, 0x527540, spin(yaw, 0, -0.19))
          continue
        }
        const clear = blocksView(point(u, H, 0))
        const broken = j === crack
        const rise = clear ? 0 : 0.092 * wear() + (j === ridge ? 0.043 : 0)
        const h = broken ? 0.138 + wear() * 0.052 : height + rise
        const top = H - 0.202 + h
        const reverse = wear() < .5
        const tilt = roll * (broken ? 4 : 1.85)
        const q = spin(yaw + (reverse ? Math.PI : 0), pitch, tilt)
        stones.add(
          point(u, top - h / 2, -0.028),
          width - 0.014,
          h,
          0.244 + 0.038 * wear(),
          patina[Math.floor(wear() * patina.length)],
          q,
        )
        if (broken) {
          // A split slab seated in the top course leaves the original
          // 3.8 m wall behind the notch. Chips nest against its broken end.
          const sign = wear() < 0.5 ? 1 : -1
          const sx = width * (0.26 + 0.23 * wear())
          const x = u + sign * (width - sx) * 0.48
          const size = clear ? 0.085 : 0.124 + wear() * 0.075
          stones.add(
            point(x, H + 0.5 * size - 0.049, -0.058),
            sx,
            size,
            0.285,
            0xd1d3c9,
            spin(yaw, 0.043, -sign * 0.21),
          )
          for (let k = 0; k < 3; k++) {
            const dx = u - sign * width * (0.06 + 0.16 * k)
            const length = width * (0.12 + 0.095 * wear())
            gravel.add(
              point(dx, H + 0.009, -0.032),
              length,
              0.066 + 0.108 * wear(),
              0.158,
              0xd0d0c4,
              spin(yaw + 0.6 * wear(), 0.09, 0.24 * wear()),
            )
          }
        } else if (!clear && j === ridge && wear() < 0.6) {
          // Short remnants of a second course sit on the wall, not in the
          // lane. Their exposed ends break the long horizontal shadow.
          const cap = 0.11 + 0.15 * wear()
          const span = width * (0.48 + 0.39 * wear())
          stones.add(
            point(u, top + cap / 2 - 0.046, -0.176),
            span,
            cap,
            0.372,
            0xc8ceca,
            spin(yaw + 0.086 * wear(), 0.058, roll * 6),
          )
        }
        if (random() < 0.66) {
          const height = .017 + .02 * random()
          const shade = lichen[Math.floor(random() * lichen.length)]
          // Limit growth to small runs in the chips along the outward
          // lip. Isolated, broad polygons on flat stone look like holes.
          const bud = rng(Math.imul(face.wall, 0xa41d3) ^ Math.imul(face.cell, 0x9361) ^ j)
          if (bud() < .418) {
            const span = width * (.189 + .164 * bud())
            const count = bud() < .72 ? 2 : 3
            const mid = u + (bud() - .5) * width * .53
            // Intersect the upper face after its pitch and roll. One
            // broken slab can tilt far enough to leave a clump airborne.
            const sign = reverse ? -1 : 1
            const surface = top + .5 * h * (1 / (Math.cos(pitch) * Math.cos(tilt)) - 1)
            for (let i = 0; i < count; i++) {
              const x = mid + ((i + .5) / count - .5) * span
              const d = .034 + .035 * bud()
              const y = surface + sign * ((x - u) * Math.tan(tilt) / Math.cos(pitch) - (d + .028) * Math.tan(pitch))
              green.add(point(x, y + .001, d), span / count * (1.04 + .41 * bud()),
                height * (.71 + .53 * bud()), .037 + .079 * bud(), shade,
                spin(yaw + .62 * (bud() - .5), -.068, sign * tilt))
            }
          }
        }
      }
    }
    const curtains = random() < 0.22 ? 0 : random() < 0.53 ? 1 : 2
    for (let k = 0; k < curtains; k++) {
      // Preserve the original reserve around a standard. The actual
      // shoots occupy less than this plan so a passing lens stays clear.
      const reserve = 0.89 + random() * 1.42
      const width = 0.83 + (reserve - .89) * .716
      const h = width * (0.37 + random() * 0.19)
      const u = (k ? 1 : -1) * (0.5 + (random() * (CELL - reserve - 1)) / 2)
      if (banner && Math.abs(u) - reserve / 2 < 0.38) continue
      ivy.add(
        point(u, H + 0.078 - h / 2, random() * 0.019),
        dressing() < 0.5 ? width : -width,
        h,
        1,
        ivyTints[Math.floor(dressing() * ivyTints.length)],
        spin(yaw, 0, (random() - 0.5) * 0.068),
      )
    }
    const drift = windrow(maze, face, seed)
    for (let j = 0; j < 4; j++) {
      const u = (random() - 0.5) * 4.05
      if (random() < 0.72) {
        tufts.add(
          point(u, 0, 0.139),
          0.18,
          0.13 + 0.24 * random(),
          0.18,
          greenTint(),
          spin(yaw + random() * turn, 0, 0),
        )
        green.add(point(u, 0.011, 0.102), 0.14 + 0.25 * random(), 0.05, 0.15 + 0.149 * baseWear(),
          greenTint(), spin(yaw, 0.07, 0))
      }
      for (let k = 0; k < 2; k++) {
        const size = 0.034 + random() * 0.108
        const x = u + 0.18 * random()
        const q = spin(yaw + turn * random(), random() * 0.22, 0.076)
        // The larger flakes lie at the heel, finer ones travel further.
        // Redistribute half of the stones along each accumulated bank.
        if (drift && k) {
          const t = (j + baseWear()) / 4
          const width = (0.18 + 0.146 * baseWear()) * (1 - 0.8 * t)
          const d = 0.153 + drift.breadth * (0.37 + t) * baseWear()
          const at = drift.u - drift.side * t * t * drift.length
          gravel.add(point(at, width * 0.054, d), width, width * 0.411, width * 0.713,
            patina[Math.floor(baseWear() * patina.length)], q)
          continue
        }
        gravel.add(
          point(x, 0.054 * size, 0.126 + 0.412 * baseWear() ** 3),
          size,
          0.46 * size,
          0.68 * size,
          baseWear() < 0.58 ? 0x97a0a3 : 0xb1b5a2,
          q,
        )
      }
    }
    if (drift) {
      const { u, side, breadth } = drift
      green.add(point(u, 0.009, 0.138), 0.38 + breadth, 0.066, 0.38,
        ledgeMoss[Math.floor(baseWear() * ledgeMoss.length)], spin(yaw - 0.25 * side, 0.018, 0.025))
      const width = 0.213 + 0.116 * baseWear()
      gravel.add(point(u + side * 0.167, 0.023, 0.225), width, width * 0.537, width * 0.71,
        0x878b83, spin(yaw + side * 0.52, 0.079, -0.12))
    }
  }
  for (const { f, key, u, setback, direction, size, worn } of copingJoints(faces, seed)) {
    const wear = rng(key ^ 0xe8362)
    const sheltered = wear() < .67
    const pitch = f.yaw - direction
    const chips = worn ? 6 : 3
    for (let j = 0; j < chips; j++) {
      const x = u + (worn ? .77 : .266) * (wear() - .5)
      const depth = -setback + size * ((worn ? 1.4 : .89) * ((j + wear()) / chips - .5))
      const reach = (.063 + wear() * (worn ? .356 : .15)) * size
      gravel.add(f.point(x, H + .008, depth), reach, reach * .716, reach * .83,
        patina[Math.floor(wear() * patina.length)], spin(pitch + wear() * turn, .102, wear() * .121))
    }
    if (sheltered) {
      const spread = (worn ? 1.71 : 1.08) * size
      green.add(f.point(u, H + .009, -setback), .72*spread, .105, 1.07*spread,
        ledgeMoss[Math.floor(wear()*ledgeMoss.length)], spin(pitch, .025, .046))
      const roots = worn ? 4 : 2
      for (let i = 0; i < roots; i++) {
        const x = u + spread * .42 * (wear() - .5)
        const z = -setback + spread * ((i + wear()) / roots - .5) * .79
        const h = (.12 + .253 * wear()) * size
        tufts.add(f.point(x, H-.009, z), h * 1.72, h, h * 1.12,
          wear() > .58 ? 0x857553 : 0x526344, spin(pitch + turn * wear(), .234, -.136))
      }
    }
  }
  buildLandmarks(landmarks, { stones, oak, cage, rivets, roofs, rings, ivy })
  for (const batch of [
    walls,
    stones,
    oak,
    cage,
    flags,
    ...stitching,
    rivets,
    roofs,
    rings,
    bulbs,
    gravel,
    green,
    tufts,
    ivy,
  ]) {
    batch.flush()
    if (batch === walls) walls.mesh.thinInstanceSetBuffer('fixtures', fixtures, 4, false)
    light.cast(batch.mesh)
  }
  light.lanterns?.bind(walls.mesh,fixtures,bulbs.staticInstances())
  for (const batch of [walls, stones, oak, cage, flags, bulbs]) glow.addIncludedOnlyMesh(batch.mesh)
  cullRuins(scene, maze, light, [stones, gravel, green, tufts, ivy, cage, rivets, roofs, rings])
}
