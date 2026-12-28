import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import type { Scene } from '@babylonjs/core/scene'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { Lighting } from './Lighting'
import { Batch, material } from './Batch'
import { bowLimb, flightPlumes } from './Bow'
import { eyesInShadow, faceWrap, feltHat, hoodShell } from './Cowl'

// Height, half-width, half-depth and shadow inside the overlapping roll.
type Ring = [number, number, number, number]
function neckWrap(scene: Scene, rings: Ring[]) {
  const mesh = new Mesh('neck wrap', scene)
  const p: number[] = [],
    indices: number[] = [],
    uv: number[] = [],
    colors: number[] = [],
    normals: number[] = []
  const segments = 72
  const bottom = rings[0][0],
    span = rings.at(-1)![0] - bottom
  for (let k = 0; k < rings.length; k++) {
    const [y, w, d, roll] = rings[k]
    const v = (y - bottom) / span
    for (let i = 0; i <= segments; i++) {
      const u = i / segments,
        angle = Math.PI * (2 * u - 1)
      const sx = Math.sin(angle),
        cz = Math.cos(angle)
      const ripple =
        Math.sin(angle * 11 + Math.cos(7 * v)) * 0.42 +
        Math.sin(angle * 6 - 1.7 * v) * 0.55 +
        Math.sin(angle * 15 + 2 * v) * 0.23
      const pleat = Math.pow(Math.max(0, Math.cos(8 * angle + Math.sin(6 * v) + 0.8 * v)), 5)
      const pull = Math.sin(2 * angle + 1.7 * v) * Math.sin(Math.PI * v)
      // One diagonal fold bears the tension of the runner's loose tails.
      // Its two sides overlap the lower roll at different heights.
      const fold = v - (.46 + .23 * sx + .056 * Math.sin(3 * angle + .8))
      const creaseLine = Math.exp(-((fold / .071) ** 2))
      const lip = Math.exp(-(((fold + .094) / .083) ** 2))
      const fleck = (.025 * Math.sin(7 * angle - 8 * v) + .015 * Math.cos(10 * angle + 12 * v))
      const crease = (ripple - 1.24 * pleat) * .039 + pull * .019 + fleck +
        (.066 * lip - .057 * creaseLine) * (.65 + .35 * cz)
      // The free edge sags toward the chest. The two turns tighten at
      // different angles under the knot and bunch up over the shoulders.
      const hem =
        0.128 * Math.sin(angle - 0.9 + 2.2 * v) +
        0.044 * Math.cos(3 * angle + 2.1 * v) -
        0.16 * Math.max(0, cz) ** 3 * (1 - v) +
        .085 * Math.sin(2 * angle + 1.13) + .09 * sx * (1 - 2 * v)
      // Carry the front fold clear of the hunter's broad leather mantle.
      const ease = 0.013 * Math.max(0, cz) ** 2 * (1 - v ** 3)
      p.push(sx * w * (1 + crease), y + span * hem, cz * d * (1 + crease) + ease)
      const shadow = 0.82 + 0.13 * Math.sin(Math.PI * v) + 0.081 * Math.sin(16 * v + angle)
      const occ = (.96 - .36 * creaseLine + .05 * lip) * roll * Math.min(1.05, Math.max(0.51, shadow + crease * 2.65))
      colors.push(occ, occ, occ, 1)
      // U in [4,7] selects the rolled scarf trim on the shared cloth shader.
      uv.push(4 + 3 * u, 0.064 + 0.45 * v)
      if (k > 0 && i > 0) {
        const a = k * (segments + 1) + i,
          b = a - segments - 1
        indices.push(b - 1, a - 1, a, b - 1, a, b)
      }
    }
  }
  VertexData.ComputeNormals(p, indices, normals)
  // The UV seam sits at the nape. Keep both copies of its normals in
  // agreement as the shoulder camera follows the player into moonlight.
  for (let k = 0; k < rings.length; k++) {
    for (let j = 0; j < 3; j++) {
      const a = (segments + 1) * k * 3 + j
      const b = a + 3 * segments
      normals[a] = normals[b] = (normals[a] + normals[b]) * 0.5
    }
  }
  const data = new VertexData()
  Object.assign(data, { positions: p, indices, uvs: uv, normals, colors })
  data.applyToMesh(mesh)
  return mesh
}

// Trace one overlapping lame, then the turned brass return and fluted crown.
// Sections: height, two radii, cavity shade and warm metal edge strength.
const mould = [
  [-0.089, 0.069, 0.067, 0.38, 0],
  [-0.086, 0.086, 0.081, 0.66, 0],
  [-0.081, 0.097, 0.087, 0.99, 0.18],
  [-0.069, 0.101, 0.09, 0.96, 0],
  [-0.051, 0.103, 0.096, 0.81, 0],
  [-0.046, 0.109, 0.096, 1.03, 0.77],
  [-0.042, 0.104, 0.092, 0.65, 0],
  [-0.038, 0.093, 0.087, 0.42, 0],
  [-0.028, 0.096, 0.091, 0.56, 0],
  [-0.026, 0.11, 0.101, 0.83, 0],
  [-0.022, 0.118, 0.109, 0.98, 0.63],
  [-0.016, 0.119, 0.11, 1.1, 1],
  [-0.011, 0.117, 0.108, 0.83, 0.29],
  [-0.006, 0.114, 0.106, 0.68, 0],
  [0.001, 0.116, 0.108, 0.97, 0],
  [0.026, 0.115, 0.109, 1.03, 0],
  [0.041, 0.112, 0.106, 0.86, 0],
  [0.047, 0.109, 0.104, 1.16, 0.34],
  [0.052, 0.104, 0.099, 0.91, 0],
  [0.061, 0.095, 0.089, 0.99, 0],
  [0.071, 0.077, 0.07, 1.07, 0],
  [0.08, 0.052, 0.046, 0.93, 0],
  [0.086, 0.031, 0.027, 0.74, 0],
  [0.091, 0.024, 0.021, 1.02, 0.58],
  [0.093, 0.018, 0.016, 0.81, 0.19],
  [0.094, 0.002, 0.002, 0.98, 0],
]
const divisions = 48
function platePoint(row: number, column: number) {
  const [h, rx, rz] = mould[row]
  const a = (column * 2 * Math.PI) / divisions
  const sx = Math.sin(a),
    cz = Math.cos(a)
  const square = (x: number) => Math.sign(x) * Math.abs(x) ** 0.788
  const ribs = Math.max(0, Math.cos(8 * a)) ** 2
  const taper = Math.sin((Math.PI * Math.max(0, h + 0.01)) / 0.108)
  const flute = taper * (0.06 * ribs - 0.018)
  const apron = Math.min(1, Math.max(0, (0.075 - h) / 0.12))
  // The rolled lip rises away from the crease at the front of the sleeve.
  // Leave the upper rivet line and saddle for the quiver sling untouched.
  const flange = Math.min(1, Math.max(0, (-h - 0.01) / 0.038))
  const scallop = flange * (0.009 * cz + 0.004 * Math.cos(3 * a) - 0.003 * Math.cos(4 * a))
  const radius = 1 + flute + flange * (0.019 * Math.cos(6 * a) - 0.024 * cz)
  return {
    x: square(sx) * rx * radius,
    y: h - 0.016 * apron * sx ** 4 + 0.006 * taper * ribs + scallop,
    z: square(cz) * rz * radius,
  }
}

// Rivet centres are taken from the actual raised plate, not an estimate
// on a sphere. Local X points out towards the archer's right arm.
export const rivetSeats = [2, 6, 9, 12, 15, 18, 22].map((i) => platePoint(15, i))

function shoulderShell(scene: Scene) {
  const positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    indices: number[] = [],
    colors: number[] = []
  for (let row = 0; row < mould.length; row++) {
    const [h, , , shade, gilt] = mould[row]
    for (let col = 0; col <= divisions; col++) {
      const p = platePoint(row, col)
      const k = positions.length / 3
      const rib = col % 6 === 0 && row > 13 && row < 23
      const light = shade * (rib ? 1.08 : 1)
      const mix = gilt + (rib ? 0.12 : 0)
      // Oiled hide in the recessed channels, chased trim on the rolls.
      positions.push(p.x, p.y, p.z)
      colors.push(light * (1 + 1.26 * mix), light * (1 + 0.746 * mix), light * (1 - 0.134 * mix), 1)
      // Two leather repeats around the rim. U in [2,4] distinguishes
      // the pressed shell and its raised fittings from belts and boots.
      uvs.push(2 + (2 * col) / divisions, 0.13 + 3.73 * (h + 0.09))
      if (!row || !col) continue
      const lo = k - divisions - 1
      indices.push(lo - 1, k - 1, k, lo - 1, k, lo)
    }
  }
  const top = positions.length / 3
  positions.push(0, 0.094, 0)
  colors.push(0.82, 0.82, 0.8, 1)
  uvs.push(3, 0.81)
  for (let i = 0; i < divisions; i++) indices.push(top, top - divisions + i, top - divisions - 1 + i)
  VertexData.ComputeNormals(positions, indices, normals)
  // Share normals on the UV seam down the front of each shell.
  for (let row = 0; row < mould.length; row++) {
    for (let j = 0; j < 3; j++) {
      const a = row * (divisions + 1) * 3 + j,
        b = a + divisions * 3
      normals[a] = normals[b] = 0.5 * (normals[a] + normals[b])
    }
  }
  const mesh = new Mesh('shoulder cap', scene)
  const data = new VertexData()
  Object.assign(data, { positions, normals, uvs, colors, indices })
  data.applyToMesh(mesh)
  return mesh
}

// Turn the leather over a cord at the rim and continue it down the inside
// of the case. Heights are fractions of its length, radii of its diameter.
function quiverShell(scene: Scene) {
  const p: number[] = [],
    uv: number[] = [],
    colors: number[] = [],
    indices: number[] = [],
    normals: number[] = []
  const sides = 24
  // Axial station, radius and accessibility/edge wear.
  const lathe = [
    [0, 0.46, 0.67],
    [0.009, 0.49, 0.87],
    [0.058, 0.503, 0.94],
    [0.24, 0.514, 1],
    [0.4, 0.527, 0.91],
    [0.5, 0.525, 0.62],
    [0.596, 0.525, 0.96],
    [0.77, 0.535, 1.03],
    [0.878, 0.535, 0.84],
    [0.91, 0.54, 0.94],
    [0.934, 0.553, 1.2],
    [0.944, 0.544, 0.81],
    [0.954, 0.536, 0.61],
    [0.966, 0.557, 1.12],
    [0.98, 0.573, 1.36],
    [0.995, 0.56, 1.48],
    [1, 0.536, 1.57],
    [1, 0.487, 1.14],
    [0.993, 0.464, 0.74],
    [0.976, 0.458, 0.45],
    [0.93, 0.459, 0.264],
    [0.88, 0.451, 0.122],
  ]
  for (const [i, [t, r, shade]] of lathe.entries()) {
    for (let j = 0; j <= sides; j++) {
      const u = j / sides,
        angle = u * Math.PI * 2
      // Two subtle pressure flats and the sewn joint at the back.
      const seam = Math.cos(angle) > 0.99
      const radius = r * (1 + 0.012 * Math.cos(2 * angle + 0.27) + 0.006 * Math.sin(5 * angle))
      const boost = shade * (seam ? 0.73 : 0.98 + 0.027 * Math.sin(3 * angle))
      const k = p.length / 3
      p.push(Math.sin(angle) * radius, t - 0.5, Math.cos(angle) * radius)
      uv.push(u, 0.009 + 0.982 * t)
      colors.push(boost, boost * 0.98, boost * 0.96, 1)
      if (i && j) {
        const b = k - sides - 1
        indices.push(b - 1, k - 1, k, b - 1, k, b)
      }
    }
  }
  // Recess the dark lining below the arrow sockets. No solid disk across
  // the mouth: the viewer can see down the inside from high camera angles.
  for (const floor of [false, true]) {
    const ring = floor ? (lathe.length - 1) * (sides + 1) : 0
    const index = p.length / 3
    p.push(0, floor ? 0.38 : -0.5, 0)
    uv.push(0.5, 0.5)
    colors.push(0.11, 0.09, 0.08, 1)
    for (let j = 0; j < sides; j++) {
      const k = ring + j
      if (floor) indices.push(index, k + 1, k)
      else indices.push(index, k, k + 1)
    }
  }
  VertexData.ComputeNormals(p, indices, normals)
  const data = new VertexData()
  Object.assign(data, { positions: p, indices, uvs: uv, colors, normals })
  const mesh = new Mesh('tooling', scene)
  data.applyToMesh(mesh)
  return mesh
}

// Tapered diamond-section dagger blade along +Y from 0 (ricasso) to 1 (tip).
// Broad edge lies on Z, spine ridge along X so moonlight catches each bevel.
function daggerBlade(scene: Scene) {
  const rows: [number, number, number, number][] = [
    [0, 0.044, 0.011, 0.62],
    [0.09, 0.047, 0.011, 0.86],
    [0.28, 0.045, 0.01, 0.94],
    [0.52, 0.039, 0.009, 0.98],
    [0.74, 0.027, 0.007, 1.02],
    [0.9, 0.013, 0.004, 1.08],
    [1, 0.001, 0.001, 1.15],
  ]
  // Cross-section: front edge, right flat, back edge, left flat.
  const positions: number[] = [],
    uvs: number[] = [],
    colors: number[] = [],
    indices: number[] = []
  for (let r = 0; r < rows.length; r++) {
    const [y, width, thick, shade] = rows[r]
    const curve = 0.014 * Math.sin(y * Math.PI)
    const ring: [number, number, number, number][] = [
      [0, y, width + curve, 1.06],
      [thick, y, curve * 0.4, 0.72],
      [0, y, -width * 0.84 + curve, 0.96],
      [-thick, y, curve * 0.4, 0.72],
    ]
    const v = 0.1 + 0.8 * y
    for (let j = 0; j < 4; j++) {
      const [x, py, z, bevel] = ring[j]
      positions.push(x, py, z)
      uvs.push(j / 4, v)
      const c = shade * bevel
      colors.push(0.84 * c, 0.89 * c, 0.97 * c, 1)
    }
    if (r > 0) {
      const base = r * 4,
        prev = base - 4
      for (let j = 0; j < 4; j++) {
        const next = (j + 1) % 4
        indices.push(prev + j, prev + next, base + j, prev + next, base + next, base + j)
      }
    }
  }
  const normals: number[] = []
  VertexData.ComputeNormals(positions, indices, normals)
  const mesh = new Mesh('dagger blade', scene)
  const data = new VertexData()
  Object.assign(data, { positions, indices, uvs, normals, colors })
  data.applyToMesh(mesh)
  return mesh
}

function shadows(scene: Scene) {
  const mat = material(scene, 'contact')
  const tex = new DynamicTexture('shadow falloff', 128, scene, true)
  const c = tex.getContext()
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, '#000410d2')
  g.addColorStop(0.43, '#00061187')
  g.addColorStop(1, '#01081800')
  c.fillStyle = g
  c.fillRect(0, 0, 128, 128)
  tex.hasAlpha = true
  tex.update()
  mat.diffuseTexture = tex
  mat.useAlphaFromDiffuseTexture = true
  return new Batch(CreateGround('footprints', {}, scene), mat)
}

export function atelier(scene: Scene, light: Lighting, glow: GlowLayer) {
  const make = (m: Mesh, finish: Parameters<Lighting['surface']>[0]) => {
    const b = new Batch(m, light.surface(finish))
    light.cast(m)
    glow.addIncludedOnlyMesh(m)
    return b
  }
  const cyl = (name: string, diameterTop = 1) =>
    CreateCylinder(name, { height: 1, diameterTop, tessellation: 14 }, scene)
  const ball = (name: string) => CreateSphere(name, { segments: 6 }, scene)
  const hood = make(hoodShell(scene), 'cloak')
  const neck = make(
    neckWrap(scene, [
      [-0.068, 0.101, 0.104, 0.63],
      [-0.051, 0.154, 0.134, 0.72],
      [-0.041, 0.166, 0.156, 0.95],
      [-0.036, 0.17, 0.159, 1.06],
      [-0.031, 0.171, 0.161, 1.0],
      [-0.027, 0.164, 0.156, 0.75],
      [-0.025, 0.16, 0.155, 0.46],
      [-0.021, 0.163, 0.158, 0.72],
      [-0.014, 0.174, 0.164, 0.93],
      [-0.002, 0.179, 0.167, 0.97],
      [0.009, 0.18, 0.17, 1.0],
      [0.016, 0.177, 0.174, 1.04],
      [0.022, 0.169, 0.164, 0.88],
      [0.028, 0.161, 0.15, 0.54],
      [0.031, 0.162, 0.153, 0.72],
      [0.036, 0.169, 0.161, 0.94],
      [0.046, 0.166, 0.166, 1.07],
      [0.05, 0.156, 0.162, 1.0],
      [0.054, 0.137, 0.149, 0.87],
      [0.066, 0.126, 0.123, 0.5],
    ]),
    'wrap',
  )
  const pauldron = make(shoulderShell(scene), 'leather')

  const magic = material(scene, 'protection', 0.85)
  const glints = new Batch(ball('glint'), magic)
  glow.addIncludedOnlyMesh(glints.mesh)
  return {
    hood,
    neck,
    pauldron,
    hat: make(feltHat(scene), 'cloth'),
    veil: make(faceWrap(scene), 'cloth'),
    gaze: make(eyesInShadow(scene), 'skin'),
    glove: make(ball('glove'), 'leather'),
    cap: make(ball('lining'), 'cloth'),
    rivet: make(ball('rivet'), 'brass'),
    hide: make(cyl('straps'), 'leather'),
    quiver: make(quiverShell(scene), 'quiver'),
    brass: make(cyl('gilt'), 'brass'),
    iron: make(cyl('ironwork'), 'iron'),
    blade: make(daggerBlade(scene), 'iron'),
    cut: make(CreateBox('buckle', {}, scene), 'brass'),
    timber: make(cyl('yew'), 'wood'),
    fletching: make(CreateBox('vane', {}, scene), 'cloth'),
    recurve: make(bowLimb(scene), 'wood'),
    plumes: make(flightPlumes(scene), 'cloth'),
    shadows: shadows(scene),
    glints,
  }
}
export type Parts = ReturnType<typeof atelier>
