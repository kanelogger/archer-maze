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
import { forgedPoint } from './Broadhead'
import { eyesInShadow, faceWrap, feltHat, hoodShell } from './Cowl'

// Cut on the bias: the upper turn fits under the jaw, the loose return
// crosses at the collarbone and hangs down the chest. A single continuous
// surface keeps both ridges closed when the head or shoulders turn.
function neckWrap(scene: Scene) {
  const mesh = new Mesh('neck wrap', scene)
  const p: number[] = [], indices: number[] = [], uv: number[] = [], colors: number[] = [], normals: number[] = []
  const segments = 72, rows = 38
  const bell = (x: number) => Math.exp(-x * x)
  for (let k = 0; k <= rows; k++) {
    const v = k / rows
    for (let i = 0; i <= segments; i++) {
      const u = i / segments, angle = Math.PI * (2 * u - 1)
      const sx = Math.sin(angle), cz = Math.cos(angle)
      const front = Math.max(0, cz), nape = Math.max(0, -cz)
      const point = Math.max(0, Math.cos(angle + .27)) ** 4
      const edge = Math.min(1, 7 * v, 7 * (1 - v))
      // Two oblique creases, pulled towards the knot at the left nape.
      // They converge on the shoulder and open out towards the sternum.
      const fold = v - .54 + .29 * sx - .085 * Math.sin(3 * angle + .6)
      const under = v - .27 - .14 * sx + .052 * Math.sin(4 * angle)
      const crease = bell(fold / .064)
      const lip = bell((fold - .085) / .079)
      const pleat = bell(under / .052)
      const gather = .036 * Math.sin(6 * angle + 5.6 * v) + .024 * Math.cos(11 * angle - 3.2 * v)
        + .018 * Math.sin(15 * angle + 7.2 * v)
      const wrinkle = edge * (gather + .069 * lip - .073 * crease - .041 * pleat)
      const crown = Math.sin(Math.PI * v)
      const w = .142 + .027 * crown - .013 * v ** 3 - .018 * (1 - edge)
      const d = .142 + .025 * crown - .015 * v ** 3 - .019 * (1 - edge)
      const height = -.073 + .144 * v + .013 * sx + .009 * Math.sin(3 * angle + .4)
        - (.027 * front + .076 * point) * (1 - v) ** 1.58
        + (.007 * Math.sin(5 * angle + 1.9 * v) - .009 * nape) * (1 - v)
      const chest = front * front * (.015 + .011 * (1 - v)) + .007 * point * edge
      p.push(sx * w * (1 + wrinkle), height, cz * d * (1 + wrinkle) + chest)
      const shadow = .87 + .08 * crown + 1.6 * wrinkle - .34 * crease - .14 * pleat + .058 * lip
      const occ = Math.min(1.08, Math.max(.23, shadow)) * (.59 + .41 * edge)
      colors.push(occ, occ, occ, 1)
      // U in [4,7] selects the rolled scarf trim on the shared cloth shader.
      uv.push(4 + 3 * u, .064 + .45 * v)
      if (k && i) {
        const a = k * (segments + 1) + i, b = a - segments - 1
        indices.push(b - 1, a - 1, a, b - 1, a, b)
      }
    }
  }
  VertexData.ComputeNormals(p, indices, normals)
  for (let k = 0; k <= rows; k++) {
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
  [-0.086, 0.095, 0.09, 0.66, 0],
  [-0.081, 0.117, 0.111, 0.99, 0.18],
  [-0.069, 0.119, 0.111, 0.96, 0],
  [-0.051, 0.116, 0.107, 0.81, 0],
  [-0.046, 0.119, 0.111, 1.03, 0.77],
  [-0.042, 0.116, 0.105, 0.65, 0],
  [-0.038, 0.11, 0.101, 0.42, 0],
  [-0.028, 0.109, 0.101, 0.56, 0],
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
  [0.071, 0.087, 0.08, 1.04, 0],
  [0.08, 0.07, 0.067, 0.96, 0],
  [0.086, 0.054, 0.052, 0.82, 0],
  [0.091, 0.037, 0.036, 1.02, 0.26],
  [0.093, 0.021, 0.019, 0.88, 0.12],
  [0.094, 0.002, 0.002, 0.98, 0],
]
const divisions = 48
function platePoint(row: number, column: number) {
  const [h, rx, rz] = mould[row]
  const a = (column * 2 * Math.PI) / divisions
  const sx = Math.sin(a),
    cz = Math.cos(a)
  const square = (x: number) => Math.sign(x) * Math.abs(x) ** 0.9
  const ribs = Math.max(0, Math.cos(8 * a)) ** 2
  // Fade out the fluting before the crown. Converging raised channels
  // at a two-millimetre tip would create a second, false specular star.
  const crest = Math.min(1, Math.max(0, (rx - .01) / .06))
  const taper = Math.sin((Math.PI * Math.max(0, h + 0.01)) / 0.108) * crest * crest * (3 - 2 * crest)
  const flute = taper * (0.06 * ribs - 0.018)
  const apron = Math.min(1, Math.max(0, (0.075 - h) / 0.12))
  // The rolled lip rises away from the crease at the front of the sleeve.
  // Leave the upper rivet line and saddle for the quiver sling untouched.
  const flange = Math.min(1, Math.max(0, (-h - 0.01) / 0.038))
  const scallop = flange * (.029 * cz + .006 * Math.cos(3 * a) - .008 * Math.cos(4 * a))
  const radius = 1 + flute + flange * (0.019 * Math.cos(6 * a) - 0.024 * cz)
  return {
    x: square(sx) * rx * radius,
    y: h - 0.024 * apron * sx ** 4 + 0.0036 * taper * ribs + scallop,
    z: square(cz) * rz * radius * (1.03 - .055 * cz),
  }
}

// Rivet centres are taken from the actual raised plate, not an estimate
// on a sphere. Local X points out towards the archer's right arm.
export const rivetSeats = [2, 6, 9, 12, 15, 18, 22].map((i) => platePoint(15, i))

// A chased return runs just proud of the leather skirt. Each station
// is sampled on the same shell as the rivets.
export const pauldronRim = Array.from({ length: 21 }, (_, i) => platePoint(11, i + 2))

function shoulderShell(scene: Scene) {
  // Split the hide on the raised welt. The side keeps its two repeats
  // and the crown gets a single planar patch of undistorted grain.
  const welt = 17
  const positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    indices: number[] = [],
    colors: number[] = []
  for (let ring = 0; ring <= mould.length; ring++) {
    const crown = ring > welt
    const row = crown ? ring - 1 : ring
    const [h, , , shade, gilt] = mould[row]
    for (let col = 0; col <= divisions; col++) {
      const p = platePoint(row, col)
      const k = positions.length / 3
      const rib = col % 6 === 0 && row > 13 && row < 23
      const light = shade * (rib ? 1.05 : 1)
      const mix = .93 * gilt + (rib ? .14 : 0)
      // Oiled hide in the recessed channels, chased trim on the rolls.
      positions.push(p.x, p.y, p.z)
      colors.push(light * (1 + 1.26 * mix), light * (1 + 0.746 * mix), light * (1 - 0.134 * mix), 1)
      // Two leather repeats around the rim. U in [2,4] distinguishes
      // the pressed shell and its raised fittings from belts and boots.
      if (crown) uvs.push(3 + 3.14 * p.x, 1.18 + 3.14 * p.z)
      else uvs.push(2 + (2 * col) / divisions, 0.13 + 3.73 * (h + 0.09))
      if (!row || !col || ring === welt + 1) continue
      const lo = k - divisions - 1
      indices.push(lo - 1, k - 1, k, lo - 1, k, lo)
    }
  }
  const top = positions.length / 3
  positions.push(0, 0.094, 0)
  colors.push(0.82, 0.82, 0.8, 1)
  uvs.push(3, 1.18)
  for (let i = 0; i < divisions; i++) indices.push(top, top - divisions + i, top - divisions - 1 + i)
  VertexData.ComputeNormals(positions, indices, normals)
  // Share normals on the UV seam down the front of each shell.
  for (let row = 0; row <= mould.length; row++) {
    for (let j = 0; j < 3; j++) {
      const a = row * (divisions + 1) * 3 + j,
        b = a + divisions * 3
      normals[a] = normals[b] = 0.5 * (normals[a] + normals[b])
    }
  }
  // The two charts share a normal along every point of the welt.
  for (let col = 0; col <= divisions; col++) {
    const a = 3 * (welt * (divisions + 1) + col)
    const b = a + 3 * (divisions + 1)
    const x = normals[a] + normals[b]
    const y = normals[a + 1] + normals[b + 1]
    const z = normals[a + 2] + normals[b + 2]
    const length = Math.hypot(x, y, z)
    normals[a] = normals[b] = x / length
    normals[a + 1] = normals[b + 1] = y / length
    normals[a + 2] = normals[b + 2] = z / length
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
  g.addColorStop(0, '#00041083')
  g.addColorStop(0.43, '#00061158')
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
  const neck = make(neckWrap(scene), 'wrap')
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
    point: make(forgedPoint(scene),'iron'),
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
