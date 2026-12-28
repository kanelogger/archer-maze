import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { COOLDOWN, MAX_CHARGE, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import type { Actor, Maze } from '../core/types'
import { clamp } from '../core/math'
import type { Parts } from './Atelier'
import { patterns } from './Doublet'

type Point = [x: number, y: number, z: number, tint: number, shade?: number, travel?: number]
type Sample = (u: number, v: number, column: number, row: number) => Point

// Simulation seconds only. Stagger the first blink and vary the period so
// the eight archers never start in unison. Eyelids reopen more slowly.
export function blinkAt(id: number, t: number): number {
  const first = 0.72 + 0.36 * ((id * 3) % 8)
  if (t < first) return 0
  const elapsed = (t - first) % (3.87 + 0.157 * ((id * 5) % 8))
  if (elapsed >= 0.22) return 0
  const span = elapsed < 0.06 ? elapsed / 0.06 : Math.min(1, (0.22 - elapsed) / 0.12)
  return span * span * (3 - 2 * span)
}

/** Iris displacement in millimetres, brow tension and one-sided lift.
 * The view follows nearby visible movement until a draw fixes it on the
 * shot. It never steers the archer or reads the player's camera. */
export class Gaze {
  readonly data = new Array<number>(8 * 4).fill(0)
  private readonly yaw = new Float64Array(8)
  private readonly awake = new Uint8Array(8)
  private last = -1

  update(actors: readonly Actor[], maze: Maze, time: number) {
    const dt = time - this.last
    this.last = time
    for (const actor of actors) {
      const { id, yaw, pitch } = actor
      const k = 4 * id
      if (!actor.hp) {
        this.awake[id] = 0
        this.data.fill(0, k, k + 4)
        continue
      }
      const reset = !this.awake[id] || dt < 0 || dt > 0.25
      this.awake[id] = 1
      const delta = yaw - this.yaw[id]
      this.yaw[id] = yaw
      const turn =
        reset || dt <= 0 ? 0 : clamp(Math.atan2(Math.sin(delta), Math.cos(delta)) / (dt * 4), -1, 1)
      const sn = Math.sin(yaw),
        cs = Math.cos(yaw)
      // Carry the previous focus briefly through release. A tap should
      // never produce the fully drawn expression.
      const focus = clamp(actor.charge / MAX_CHARGE, 0, 1)
      const release = reset ? 0 : Math.min(this.data[k + 2], actor.cooldown / COOLDOWN)
      const tension = Math.max(focus * focus * (3 - 2 * focus), release)
      const scan = time * 1.83 + id * 2.997
      const glance = clamp(4 * Math.sin(scan), -1, 1)
      const strafe = (actor.vx * cs - actor.vz * sn) / actor.speed
      let horizontal = glance * 0.156 + 0.087 * strafe
      let vertical = 0.042 * Math.sin(scan * 1.53)
      let best = Infinity
      if (tension < 1)
        for (const rival of actors) {
          if (!rival.hp || rival.id === id) continue
          const dx = rival.x - actor.x,
            dz = rival.z - actor.z
          const dist2 = dx * dx + dz * dz
          const depth = sn * dx + cs * dz,
            across = cs * dx - sn * dz
          if (dist2 >= VISION * VISION || depth <= 0 || Math.abs(across) > 0.7 * depth) continue
          const cost = dist2 + 96 * (across / depth) ** 2
          if (cost >= best || !hasLineOfSight(maze, actor, rival)) continue
          best = cost
          const lead = 0.065 * (rival.vx * cs - rival.vz * sn)
          horizontal = Math.atan2(across + lead, depth)
          vertical = Math.atan2(0.81 * rival.height - 0.88 * actor.height, Math.sqrt(dist2)) - pitch
        }
      // Match the offset of the pitched hood and the small inward turn of
      // the head when the drawing hand comes up to the cheek.
      const x = clamp(
        12 * ((horizontal + 0.23 * turn) * (1 - tension) + 0.07 * tension) + 0.083 * Math.sin(13 * scan),
        -5.3,
        5.3,
      )
      const y = clamp(12 * (0.062 + 0.32 * pitch + vertical * (1 - tension)), -2.1, 2.1)
      const follow = reset ? 1 : 1 - Math.exp(-dt * (23 + 19 * blinkAt(id, time)))
      this.data[k] += follow * (x - this.data[k])
      this.data[k + 1] += follow * (y - this.data[k + 1])
      this.data[k + 2] += follow * (tension - this.data[k + 2])
      this.data[k + 3] += follow * ((1 - tension) * (0.18 * glance + 0.64 * turn) - this.data[k + 3])
    }
  }
}

/** Sew a collection of curved panels into a single instanced template. */
class Panels {
  private positions: number[] = []
  private indices: number[] = []
  private colors: number[] = []
  private uvs: number[] = []

  patch(cols: number, rows: number, sample: Sample, textureScale = 1, uvOffset = 0) {
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const u = col / cols,
          v = row / rows
        const [x, y, z, rgb, shade = 1, travel = 1] = sample(u, v, col, row)
        const i = this.positions.length / 3
        this.positions.push(x, y, z)
        this.colors.push(
          ((rgb >> 16) * shade) / 255,
          (((rgb >> 8) & 255) * shade) / 255,
          ((rgb & 255) * shade) / 255,
          travel,
        )
        this.uvs.push(
          uvOffset + 0.5 + 0.88 * (u - 0.5) * textureScale,
          0.545 + 0.77 * (v - 0.5) * textureScale,
        )
        if (col && row) {
          const a = i - cols - 2
          this.indices.push(a, i - 1, i, a, i, a + 1)
        }
      }
    }
  }

  mesh(scene: Scene, name: string) {
    const mesh = new Mesh(name, scene)
    const normals: number[] = []
    VertexData.ComputeNormals(this.positions, this.indices, normals)
    const data = new VertexData()
    data.positions = this.positions
    data.indices = this.indices
    data.uvs = this.uvs
    data.colors = this.colors
    data.normals = normals
    data.applyToMesh(mesh)
    return mesh
  }
}

// Height, half-width, nape depth, opening depth and opening half-angle.
// The arch extends over the eyes, then rolls back toward the crown.
const cut = [
  [-0.201, 0.151, -0.137, 0.065, 1.12],
  [-0.184, 0.161, -0.168, 0.082, 1.06],
  [-0.168, 0.15, -0.177, 0.09, 1.04],
  [-0.154, 0.155, -0.181, 0.095, 1.02],
  [-0.141, 0.145, -0.183, 0.099, 1.03],
  [-0.122, 0.15, -0.171, 0.105, 1.01],
  [-0.101, 0.148, -0.176, 0.111, 1.04],
  [-0.081, 0.142, -0.17, 0.119, 1.03],
  [-0.059, 0.141, -0.167, 0.115, 1.02],
  [-0.033, 0.142, -0.16, 0.115, 1.03],
  [-0.01, 0.139, -0.156, 0.114, 1.04],
  [0.009, 0.136, -0.15, 0.117, 1.03],
  [0.03, 0.133, -0.14, 0.124, 1.012],
  [0.042, 0.131, -0.134, 0.135, 0.942],
  [0.052, 0.128, -0.129, 0.148, 0.832],
  [0.063, 0.123, -0.123, 0.162, 0.668],
  [0.071, 0.121, -0.118, 0.177, 0.475],
  [0.078, 0.117, -0.113, 0.188, 0.316],
  [0.083, 0.115, -0.108, 0.196, 0.153],
  [0.088, 0.113, -0.104, 0.201, 0],
  [0.098, 0.109, -0.096, 0.201, 0],
  [0.114, 0.095, -0.079, 0.18, 0],
  [0.134, 0.076, -0.051, 0.151, 0],
  [0.147, 0.059, -0.022, 0.127, 0],
  [0.157, 0.04, 0.002, 0.103, 0],
  [0.164, 0.02, 0.027, 0.084, 0],
  [0.166, 0.001, 0.055, 0.057, 0],
]
const brow = cut.findIndex((row) => row[4] === 0)
const bump = (t: number) => Math.exp(-t * t)

function hoodPoint(u: number, row: number): Point {
  const [y, w, back, lip, gap] = cut[row]
  const a = gap + (2 * Math.PI - 2 * gap) * u
  const sn = Math.sin(a),
    cs = Math.cos(a)
  const neck = clamp((0.014 - y) * 5.6, 0, 1)
  const fullness = Math.sin(Math.PI * u)
  const draw = Math.sin(2 * a + 0.74) * 0.018
  const crown = clamp(1 - Math.abs(y - 0.06) * 8, 0, 1)
  // Compression folds at the nape taper into longer, softer creases on top.
  const tuck = bump((y + 0.111 + draw) / 0.019) - 0.64 * bump((y + 0.139 + draw) / 0.011)
  const grain = 0.014 * Math.sin(5 * a + y * 19) + 0.013 * Math.sin(9 * a - y * 12)
  // Two darts run down either side of the centre panel. Let the loose peak
  // fall backwards in their wake, above the tighter band around the temple.
  const dart = Math.abs(u - 0.5) - 0.127 + 0.052 * y + 0.021 * Math.sin(14 * y + u * 2)
  const pinch = (bump(dart / 0.032) - 0.61 * bump((dart - 0.057) / 0.037)) * bump((y - 0.009) / 0.13)
  const diagonal = y + 0.106 - 0.29 * Math.abs(w * sn) + 0.019 * Math.sin(a * 3.4)
  const pucker = bump(diagonal / 0.016) - 0.69 * bump((diagonal - 0.027) / 0.02)
  const tip = clamp((0.166 - y) / 0.033, 0, 1)
  const peak = bump((y - 0.093) / 0.076) * bump((u - 0.5) / 0.165) * tip
  const fold =
    (grain - 0.11 * tuck + 0.05 * neck * Math.sin(8 * a + y * 57) - 0.063 * pinch - 0.075 * pucker) *
    fullness *
    tip
  // Fold the raw edge inside the neck wrap. The bottom 8 cm compress
  // towards the neck as the archer looks down to aim.
  const collar = clamp((-y - 0.077) / 0.092, 0, 1) * fullness
  const x = w * sn * (1 + fold - 0.17 * collar) + 0.009 * peak
  const v = (1 + cs) / (1 + Math.cos(gap))
  const z = back + (lip - back) * v + fold * cs * 0.18 - 0.052 * peak + 0.074 * collar
  const rise = 0.009 * neck * Math.sin(4 * a + y * 18) - 0.018 * neck * fullness ** 4 + 0.019 * peak
  const shade = 1.01 + fold * 2.3 - 0.27 * neck + 0.09 * crown - 0.25 * bump((u - 0.5) * 38)
  return [x, y + rise, z, 0xffffff, shade]
}

export function hoodShell(scene: Scene) {
  const shell = new Panels()
  shell.patch(48, cut.length - 1, (u, _v, _j, i) => hoodPoint(u, i))
  // The inner lining runs to the rolled edge on both sides of the arch.
  shell.patch(32, cut.length - 1, (u, _v, _j, i) => {
    const [x, y, z] = hoodPoint(u, i)
    // At the deeply folded nape shrink towards the skull. A fixed offset
    // here would let the dark lining break through the outer cloth.
    const back = Math.sin(Math.PI * u)
    return [x * (0.929 - 0.083 * back), y - 0.006, z * 0.94 - 0.009 + 0.035 * back * back, 0x423f48, 0.73]
  })
  // A folded centre welt with a row of linen stitches on either side. Each
  // half spans exactly one panel edge, keeping the thread on the ridged cloth.
  shell.patch(12, cut.length - 1, (u, _v, j, i) => {
    const [x, y, z] = hoodPoint(0.5 + (u - 0.5) / 24, i)
    const d = Math.abs(j - 6)
    const bead = [0.005, 0.0045, 0.003, 0.0038, 0.003, 0.001, 0.0003][d]
    const top = clamp((y - 0.061) * 10, 0, 1)
    const thread = d === 3
    const tint = thread ? 0xffc679 : d > 4 ? 0x635b58 : 0xdec7ad
    const shade = thread ? (i % 2 ? 1.46 : 2.38) : d === 2 ? 0.63 : 1.21
    return [x, y + top * bead, z - (1 - top) * bead, tint, shade]
  })
  return shell.mesh(scene, 'hood')
}

// Hand-blocked felt: the brim turns up at one ear and droops over
// the eyes. The short crown is pinched at the temples and hollow at
// the top. The folded welt and leather band follow its outline.
export function feltHat(scene: Scene) {
  const hat = new Panels()
  // Vertical station, transverse and longitudinal radii, shade and finish.
  const profile = [
    [-.012,.128,.174,.40], [-.014,.188,.212,.53], [-.013,.237,.254,.69],
    [-.012,.246,.257,.74], [-.008,.249,.26,.93,1], [-.003,.248,.26,1.11,1],
    [.000,.245,.257,.81], [.001,.241,.254,.78], [.002,.235,.25,1.07],
    [.003,.2,.232,1.0], [.006,.166,.197,.62], [.009,.164,.194,.41],
    [.011,.168,.198,.75,2], [.014,.168,.198,.97,2], [.017,.167,.197,1.1,1],
    [.019,.166,.197,.75,2], [.041,.163,.194,.74,2], [.044,.163,.194,1.11,1],
    [.047,.162,.193,.82,2], [.048,.156,.189,.54], [.067,.153,.177,.91],
    [.087,.147,.166,1.02], [.103,.137,.15,1.11], [.113,.12,.131,1.21],
    [.117,.105,.115,1.09], [.112,.089,.094,.96], [.102,.07,.075,.75],
    [.097,.043,.05,.68], [.098,0,0,.72],
  ]
  hat.patch(72, profile.length - 1, (u, _v, col, k) => {
    const [h, w, d, shade, trim] = profile[k]
    const a = Math.PI * 2 * u
    const x = Math.sin(a), z = Math.cos(a)
    const brim = clamp((w - .169) / .08, 0, 1)
    const pinch = bump((Math.abs(x) - .57) / .29) * Math.max(0, z) * bump((h - .09) / .03)
    const roll = (.033 * x * x + .015 * x - .012 * z + .009 * Math.sin(3 * a + .29)) * brim
    const dent = .014 * x * x * bump((h - .112) / .016) * (w / .147)
    const ripple = (.003 * Math.cos(4 * a) + .002 * Math.sin(7 * a + 12 * h)) * w / .15
    const tint = trim === 2 ? 0x512f23 : trim === 1 ? 0xd29954 : 0xffffff
    const stitch = trim === 1 && col % 2 ? .55 : 1
    const edge = 1 - .15 * pinch
    return [x * (w + ripple) * edge, h + roll + dent, z * (d + ripple) * edge, tint, shade * stitch]
  })
  return hat.mesh(scene, 'blocked felt')
}

export function faceWrap(scene: Scene) {
  const cloth = new Panels()
  for (const edge of [0, 1]) {
    // A rolled and topstitched facing closes the lining around the hood.
    cloth.patch(
      14,
      brow,
      (t, _v, j, i) => {
        const [x, y, z] = hoodPoint(edge, i)
        const roll = Math.sin(t * Math.PI)
        const piped = j === 5 || j === 6
        const seam = j === 10
        const tint = piped ? 0xa37842 : seam ? 0xb9976c : j < 4 ? 0x28242a : j === 8 ? 0x161823 : 0x434354
        return [
          x * (0.929 + 0.071 * t) + Math.sign(x) * roll * 0.0032,
          y - 0.006 * (1 - t) + 0.002 * roll,
          z * (0.94 + 0.06 * t) - 0.009 * (1 - t) + 0.005 * roll + (piped ? 0.0012 : 0),
          tint,
          seam && i % 2 ? 0.48 : 0.89 + 0.11 * Math.sin(i * 0.96),
        ]
      },
      0.3,
    )
  }

  // A bias-cut veil bears on the nose and wraps towards the jaw. An
  // underturned lining makes a thick hem rather than a flat front sheet.
  for (const layer of [0, 1]) {
    const edge = [
      0, 0.002, 0.004, 0.006, 0.008, 0.011, 0.015, 0.021, 0.029, 0.039, 0.049, 0.06, 0.071, 0.082, 0.095,
      0.106, 0.116,
    ]
    cloth.patch(
      56,
      edge.length - 1,
      (u, _v, _j, i) => {
        const theta = (u - 0.5) * 3.67
        const cheek = Math.sin(theta),
          front = Math.cos(theta)
        const nose = bump(cheek * 3.6)
        const offset = edge[i]
        const tension = Math.sin(cheek * 6.1 + 0.65) * .0033
        const bridge = -0.022 + 0.020 * nose + 0.006 * cheek + tension
        const y = bridge - layer * (0.047 + 0.026 * cheek) - offset
        const seam = i === 3
        const roll = 0.0032 * bump((offset - 0.0027) / 0.0022) - 0.002 * bump((offset - 0.008) / 0.0018)
        const diagonal = offset + 0.023 * cheek + 0.009 * cheek * cheek + 0.005 * Math.sin(cheek * 8)
        const tuck =
          0.006 * bump((diagonal - 0.028) / 0.008) -
          0.004 * bump((diagonal - 0.043) / 0.009) +
          0.003 * bump((diagonal - 0.057) / 0.013)
        const jaw = clamp((offset + layer * .046 - .033) / .09, 0, 1)
        const dart = bump((offset - .026 + .049 * cheek - .014 * layer) / .007)
        const gather = (Math.sin(23 * cheek - 54 * offset) + .58 * Math.cos(39 * cheek + 68 * offset)) *
          (.0018 + jaw * .0014) * bump((Math.abs(cheek) - .51) / .32)
        const depth =
          .133 + gather - .0043 * dart +
          0.02 * nose * Math.exp(-offset * 22) +
          0.006 * layer +
          tuck +
          roll -
          (0.019 * offset) / 0.116
        const light =
          .92 + tuck * 31 + roll * 55 - .28 * Math.abs(cheek) - .15 * bump((offset - .012) / .003) -
          .19 * dart + gather * 45 - .19 * jaw
        const binding = seam ? (i + Math.floor(84 * u)) % 2 ? 0x947f63 : 0x514838 : 0
        return [.113 * cheek * (1 - .16 * jaw), y, front * depth, binding || (layer ? 0x343944 : 0x41485b), light]
      },
      0.68,
    )
  }
  return cloth.mesh(scene, 'face veil')
}

// Warm cheekbones, cooler shadows beneath the brow and a narrow nose
// bridge. Keep the outer corners of the eyelids above the orbital recess.
function faceDepth(x: number, y: number) {
  const r = Math.abs(x)
  const skull = 0.111 * Math.sqrt(Math.max(0, 1 - (x / 0.111) ** 2))
  const brow = 0.011 * bump((y - 0.026 - 0.12 * r) / 0.014) * bump((r - 0.032) / 0.043)
  const nose = 0.02 * bump(x / 0.016) * bump((y + 0.011) / 0.04)
  const socket = 0.009 * bump((y - 0.007) / 0.014) * bump((r - 0.035) / 0.024)
  const cheek = 0.009 * bump((y + 0.016) / 0.018) * bump((r - 0.057) / 0.026)
  return skull + brow + nose - socket + cheek
}

export function eyesInShadow(scene: Scene) {
  const face = new Panels()
  face.patch(
    54,
    26,
    (u, v) => {
      const x = (u - 0.5) * 0.206
      const y = -0.042 + v * 0.126
      const temple = bump(x / 0.086)
      const orbital = bump((Math.abs(x) - 0.036) / 0.027) * bump((y - 0.015) / 0.013)
      const shade = 0.27 + 0.76 * temple * bump((y + 0.003) / 0.055) - 0.29 * orbital
      return [x, y, faceDepth(x, y), 0xbe8264, shade]
    },
    0.53,
  )
  for (const side of [-1, 1]) {
    // Taper the brow towards the temple and recess a crease under its arch.
    face.patch(
      21,
      5,
      (u, v) => {
        const t = side > 0 ? u : 1 - u
        const x = side * (0.012 + 0.059 * t + 0.0025 * v * (1 - t))
        const root = bump(t / 0.137)
        const breadth = (0.0089 - 0.0078 * t * t) * (1 - 0.55 * root)
        const tufts = 0.00062 * Math.cos(t * 53 + side * 2.7 + v * 4)
        const y = 0.014 + 0.0052 * Math.sin(t * 2.68) + v * breadth + tufts
        return [
          x,
          y,
          faceDepth(x, y) + 0.0019,
          0x422b21,
          0.51 + 0.18 * Math.sin(48 * u) + 0.67 * Math.abs(2 * v - 1) + 0.94 * root,
          0, // the vertex shader uses this marker to vary brow thickness
        ]
      },
      0.16,
    )
    const lid = (u: number) => {
      const t = (u - 0.5) * 2
      const x = side * 0.035 + t * 0.0186
      const h = 0.0056 * (1 - 0.984 * t * t) ** 0.76 * (1 - side * t * 0.11)
      const y = 0.0066 + side * 0.0011 * t - 0.00062 * t * t
      return { x, y, h, t }
    }
    face.patch(
      34,
      14,
      (u, v) => {
        const { x, y, h, t } = lid(u)
        const ey = (2 * v - 1) * h
        // The iris moves independently in the fragment shader.
        const shade = (1 - 0.36 * v * v) * (0.97 - 0.18 * t * t)
        const z = faceDepth(x, y + ey) + 0.0027 + 0.0042 * (1 - t * t) - 0.001 * v * v
        return [x, y + ey, z, 0xe3d8c9, shade]
      },
      0.065,
      2,
    )
    for (const upper of [-1, 1]) {
      // A projecting lid and a fine lash line cast a distinct upper shadow.
      face.patch(
        34,
        7,
        (u, v) => {
          // Rows walk down the cheek on the lower lid. Reverse its
          // columns as well so both lids face out with culling enabled.
          const { x, y, h, t } = lid(upper > 0 ? u : 1 - u)
          const margin = upper * h * 0.86
          const py = y + margin + upper * v * (0.0045 + h * 0.64)
          // Upper and lower lashes meet below the pupil. A tiny overlap
          // closes the crease, with the outer folds of skin held in place.
          const travel = (-0.27 * h - margin - upper * 0.00018) * (1 - v)
          const edge = 0.0022 + 0.003 * (1 - t * t)
          const roll = 0.0023 * Math.sin(v * Math.PI)
          const z = faceDepth(x, py) + edge * (1 - v) + 0.0006 + roll
          const lash = v < 0.2
          const color = lash ? (upper === 1 ? 0x301e1c : 0x744134) : 0xc2896f
          return [x, py, z, color, upper > 0 ? 0.68 + 0.2 * v : 0.85 - 0.12 * v, travel]
        },
        0.107,
        4,
      )
    }
  }
  return face.mesh(scene, 'eyes in shade')
}

// Independent brow height, eye spacing, orbital height and complexion.
// The face is instanced separately from the hood, preserving the sewn rim.
const portraits = [
  [0, 1, 1, 0xffe7ce],
  [-0.002, 0.93, 1.07, 0xf5c8a4],
  [0.002, 1.045, 0.93, 0xcba486],
  [0.004, 0.94, 1.03, 0xffedda],
  [-0.002, 0.97, 0.88, 0xd69b73],
  [0.003, 1.04, 1.05, 0xffddc4],
  [0.001, 0.958, 0.89, 0xe7ad86],
  [0.004, 1.018, 0.91, 0xd9b595],
]
const veilDyes = [0xe6e2e1, 0xecc7fc, 0x93e8eb, 0xa0dbb1, 0xedcea0, 0xffbfcc, 0xffba9c, 0xd0d49f]

export function drawCowl(
  b: Parts,
  a: Actor,
  head: V,
  look: Quaternion,
  s: number,
  dye: number,
  accent: number,
): void {
  // Small pattern variations keep the different archer silhouettes distinct.
  const { hunter, scout, head: style } = patterns[a.id]
  const width =
    1 + (style === 'mantle' ? 0.123 : hunter ? 0.061 : scout ? -0.049 : 0) + 0.015 * ((a.id % 3) - 1)
  const tilt =
    1 + (style === 'mantle' ? 0.117 : scout ? 0.045 : hunter ? -0.022 : 0) + 0.014 * (((a.id * 3) % 5) - 2)
  const p = (x: number, y: number, z: number) =>
    new V(x * width * s, y * tilt * s, z * s).applyRotationQuaternionInPlace(look).addInPlace(head)
  // Keep the dark skull clear of the curved nape, including the shallowest
  // crown on the player's pattern. It only closes the void behind the eyes.
  b.cap.add(p(0, -0.018, -0.004), 0.191 * width * s, 0.23 * tilt * s, 0.178 * s, 0x080a10, look)
  b.hood.add(head, width * s, tilt * s, s, dye, look)
  b.veil.add(head, width * s, tilt * s, s, veilDyes[a.id], look)
  const [browHeight, spacing, opening, tone] = portraits[a.id]
  b.gaze.add(p(0, browHeight, 0.008), width * spacing * s, tilt * opening * s, s, tone, look)
  const side = a.id % 2 ? 1 : -1
  const [x, y, z] = hoodPoint(side > 0 ? 0 : 1, 6)
  b.rivet.add(p(x, y, z + 0.003), 0.014 * s, 0.017 * s, 0.01 * s, 0xb8894d, look)
  // All headwear stays in the pitched head frame.
  const band = (height: number, h: number, roll: number) => {
    const q = look.multiply(Quaternion.RotationAxis(V.Forward(), roll))
    // The feathered archer wears the sash lower, across the deep nape
    // pleat. Fit that loop around both seams of the hood.
    const crest = style === 'crest'
    const wrap = style === 'headwrap'
    b.neck.add(
      p(0, height, wrap ? 0.029 : crest ? 0.023 : 0.02),
      (crest ? 0.767 : 0.883) * width * s,
      h * s,
      (crest ? 1.19 : wrap ? 1.248 : 1.122) * s,
      crest ? 0x503452 : accent,
      q,
    )
  }
  if (style === 'brim' || style === 'felt') {
    const wide = style === 'brim'
    const cant = Quaternion.RotationYawPitchRoll(0, wide ? .013 : -.02, wide ? -.047 : .065)
    const q = look.multiply(cant)
    const w = wide ? 1.08 : .937
    const hat = p(0, .079, .023)
    b.hat.add(hat, width * w * s, (wide ? 1 : 1.04) * s, s, wide ? 0x80502b : 0x56603c, q)
    // Strap clasp sits over the temple instead of the centre of the face.
    const clasp = new V(.116 * w * width, .031, .142).scaleInPlace(s).applyRotationQuaternionInPlace(q).addInPlace(hat)
    const mount = q.multiply(Quaternion.RotationAxis(V.Up(), .68))
    b.cut.add(clasp, .037 * s, .033 * s, .007 * s, 0xb58849, mount)
    b.rivet.add(clasp, .018 * s, .016 * s, .02 * s, 0x653821, mount)
  } else if (style === 'helm') {
    const steel = 0x526473
    b.pauldron.add(p(0, .084, .012), 1.57 * s, .313 * s, 2.04 * s, steel, look)
    b.pauldron.add(p(0, .12, .022), 1.295 * width * s, .9 * s, 1.69 * s, steel, look)
    b.brass.add(p(0, .094, .017), .367 * s, .008 * s, .424 * s, 0xb88448, look)
    for (const j of [-1, 1]) {
      const lower = p(.141 * j, -.052, .065)
      b.hide.link(p(.129 * j, .085, .077), lower, .05 * s, 0x3a4656)
      b.rivet.add(lower, .043 * s, .047 * s, .047 * s, 0x997448, look)
    }
    b.rivet.add(p(0, .095, .227), .024 * s, .026 * s, .014 * s, 0xb38957, look)
  } else if (style === 'headwrap') {
    band(0.095, 0.52, 0.09)
    band(0.129, 0.45, -0.079)
    b.cap.add(p(0.117, 0.108, -0.106), 0.105 * s, 0.087 * s, 0.077 * s, accent, look)
  } else if (style === 'crest' || style === 'plume') {
    const tall = style === 'crest'
    const side = tall ? 1 : -1
    if (tall) band(0.094, 0.266, -0.105)
    const socket = p(0.13 * side, 0.049, -0.024)
    const across = V.Right().applyRotationQuaternionInPlace(look)
    for (let k = 0; k < (tall ? 3 : 2); k++) {
      const end = p((0.171 + 0.048 * k) * side, (tall ? 0.31 : 0.188) - k * 0.044, -0.126 - 0.056 * k)
      const axis = end.subtract(socket)
      const length = axis.length()
      // Flatten each plume across the brow, keeping that broad vane fixed
      // to the same side as the head turns.
      axis.normalize()
      const facing = V.Cross(across, axis).normalize()
      const q = Quaternion.RotationQuaternionFromAxis(V.Cross(axis, facing), axis, facing)
      b.plumes.add(V.Lerp(socket, end, 0.5), 0.038 * s, length, 0.007 * s, k === 0 ? accent : 0xdac89f, q)
      b.hide.link(socket, V.Lerp(socket, end, 0.91), 0.0045 * s, 0x6d4730)
    }
    b.rivet.add(socket, 0.056 * s, 0.067 * s, 0.049 * s, 0xcd9246, look)
  }
}
