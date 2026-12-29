import type { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { clamp, distanceSq } from '../core/math'
import type { GameSimulation } from '../core/GameSimulation'
import type { Actor } from '../core/types'
import { COOLDOWN } from '../config/balance'
import { Palette, Skin, perpendicular, type Binding } from './LimbSkin'
import { patterns } from './Doublet'
import { garmentIndices, garmentNormals } from './GarmentNormals'
import type { Lighting } from './Lighting'

type LegCut = 'hunter' | 'ranger' | 'scout'
const legCuts: LegCut[] = patterns.map(p => p.hunter ? 'hunter' : p.scout ? 'scout' : 'ranger')
type Finish = 'cloth' | 'leather' | 'brass'
type Section = [x: number, y: number, z: number, radiusX: number, radiusZ: number, color?: number]
type Options = {
  sides: number
  tone: number
  x?: V
  axis?: V
  square?: number
  gather?: number
  crease?: number
  sleeveEdge?: number
  digit?: number
}

const down = V.Down(),
  front = V.Forward()
const linen = 0x313e59,
  trouser = 0x202b43
const hide = 0x5b3829,
  boot = 0x402a20,
  dark = 0x2c1c1b,
  welt = 0x52362b
const brass = 0xb07b42,
  gilt = 0xe8b563

// Carry a muted shade of each doublet onto its sleeves. Precompute the
// multipliers so changing a pose never rewrites the static colour stream.
const sleeveDyes = patterns.map(({ dye }) => [
  0.39 + 0.94 * ((dye >> 16) / 255),
  0.28 + 0.9 * (((dye >> 8) & 255) / 255),
  0.14 + 0.81 * ((dye & 255) / 255),
])

const trouserDyes = sleeveDyes.map(([red, green, blue]) => [1.17 * red, green, 0.82 * blue])

// The pattern is built once in a neutral pose. Positive Y points from the hinge
// to the shoulder/hip. The glove and foot patterns have their own local frame.
class Pattern {
  positions: number[] = []
  colors: number[] = []
  uv: number[] = []
  indices: number[] = []
  normals: number[] = []
  readonly skin = new Skin()
  readonly weights = this.skin.offsets
  readonly corrections: number[] = []
  private seams: number[] = []

  constructor(readonly cloth?: 'sleeve' | 'trouser') {}

  loft(
    rows: Section[],
    { sides, tone, x = V.Right(), axis, square = 1, gather = 0, crease = 0, sleeveEdge, digit }: Options,
  ) {
    const path = rows.map(([a, b, c]) => new V(a, b, c))
    const initial = this.positions.length / 3
    let length = 0
    let across = x
    for (let k = 0; k < rows.length; k++) {
      const p = path[k]
      if (k) length += V.Distance(p, path[k - 1])
      const direction =
        axis ?? path[Math.min(k + 1, rows.length - 1)].subtract(path[Math.max(0, k - 1)]).normalize()
      across = perpendicular(direction, across)
      const outward = V.Cross(direction, across)
      const [, , , w, d, rgb = tone] = rows[k]
      const first = this.positions.length / 3
      this.seams.push(first, first + sides)
      for (let j = 0; j <= sides; j++) {
        const t = j / sides,
          angle = 2 * Math.PI * t
        const sx = Math.sin(angle),
          cz = Math.cos(angle)
        let shade = 1
        let crimp =
          gather *
          (0.43 * Math.sin(angle * 6 + length * 11) +
            0.35 * Math.cos(angle * 3 + length * 38) +
            0.22 * Math.sin(angle * 4 - length * 63))
        if (crease) {
          // Wrinkles run diagonally from the compressed inside of the joint.
          // Vary their angle by side, and leave the stretched outside smooth.
          const compression = clamp(0.54 + cz * Math.sign(crease) * 0.51, 0, 1)
          const bias = p.y - 0.039 * sx * crease + (sleeveEdge ? 0.017 * Math.sin(2 * angle + crease) : 0)
          const relief = (h: number) => {
            const fold = (y: number, width: number) => Math.exp(-(((h - y) / width) ** 2))
            if (sleeveEdge) {
              // Broad buckles at the biceps narrow into the elbow. The
              // dynamic part of each fold follows the inside of the bend.
              return (
                0.064 * fold(0.132, 0.023) - 0.081 * fold(0.104, 0.014) +
                0.076 * fold(0.062, 0.02) - 0.079 * fold(0.041, 0.012) -
                0.059 * fold(-0.009, 0.017)
              )
            }
            return (
              0.065 * fold(0.094, 0.022) -
              0.089 * fold(0.06, 0.017) +
              0.031 * fold(0.027, 0.035) -
              0.065 * fold(-0.013, 0.017)
            )
          }
          // Store displacement and slope. Only the inside of the moving
          // joint compresses at runtime; the outside stays under tension.
          const inset = relief(bias)
          crimp += compression * inset * 0.31
          this.corrections.push(inset, (w * (relief(bias + 0.002) - relief(bias - 0.002))) / 0.004)
          crimp -= 0.05 * Math.exp(-(((p.y + sx * 0.076 * crease - 0.162) / 0.021) ** 2)) * (1 - compression)
          if (sleeveEdge) {
            // A gathered, padded opening follows the tilted edge of the
            // guard. Leave the layer underneath pinched and in shadow.
            const hem = p.y - sleeveEdge + 0.008 * sx * sx - 0.006 * cz
            const gather = hem + 0.012 * Math.sin(2 * angle + crease)
            const tuck = clamp((hem + 0.008) / 0.028, 0, 1)
            const pleat = (v: number, width: number) => Math.exp(-((v / width) ** 2))
            const roll = pleat(gather + 0.019, 0.012)
            const welt = pleat(gather + 0.034, 0.009)
            const bunch = 0.32 + 0.68 * Math.max(0, Math.cos(2 * angle - crease))
            const diagonal = p.y - 0.087 + 0.058 * sx * crease + 0.022 * Math.sin(2 * angle + 1.1)
            const fold = pleat(diagonal, 0.016) - 0.82 * pleat(diagonal - 0.023, 0.012)
            crimp += (0.082 * roll - 0.053 * welt) * bunch - 0.137 * tuck + 0.056 * fold * (1 - 0.6 * bunch)
            shade = 1 - 0.35 * tuck - 0.17 * pleat(hem, 0.012) - 0.088 * welt * bunch
          }
        }
        const u = w * (1 + crimp) * Math.sign(sx) * Math.abs(sx) ** square
        const v = d * (1 + crimp) * Math.sign(cz) * Math.abs(cz) ** square
        this.positions.push(
          p.x + across.x * u + outward.x * v,
          p.y + across.y * u + outward.y * v,
          p.z + across.z * u + outward.z * v,
        )
        if (digit !== undefined) this.weights[first + j] = this.skin.finger(digit, k / (rows.length - 1))
        const value = shade * clamp(1 + crimp * 2.6, 0.6, 1.19) / 255
        this.colors.push((rgb >> 16) * value, ((rgb >> 8) & 255) * value, (rgb & 255) * value, 1)
        this.uv.push(t, length * 2.4)
        if (k && j) {
          const a = first + j - sides - 2
          this.indices.push(a, a + 1, a + sides + 1, a + 1, a + sides + 2, a + sides + 1)
        }
      }
    }
    // Close the toe and heel, cuffs and finger tips without adding a seam
    // through the middle of the cap. Opposite ends have opposite winding.
    for (const end of [0, rows.length - 1]) {
      const ring = initial + end * (sides + 1)
      const center = this.positions.length / 3
      const point = path[end],
        color = rows[end][5] ?? tone
      if (crease) this.corrections.push(0, 0)
      if (digit !== undefined) this.weights[center] = this.skin.finger(digit, end ? 1 : 0)
      this.positions.push(point.x, point.y, point.z)
      this.colors.push((color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255, 1)
      this.uv.push(0.5, end ? length * 2.4 + 0.01 : -0.01)
      for (let j = 0; j < sides; j++) {
        const k = ring + j
        if (end) this.indices.push(center, k, k + 1)
        else this.indices.push(center, k + 1, k)
      }
    }
  }

  // A small bevel on each rim gives belts and cuffs a thickness under grazing light.
  belt(y: number, w: number, d: number, thickness: number, tone: number, sides: number, tilt = 0, cross = 0) {
    const band = this.positions.length
    const a = y + thickness / 2,
      b = y - thickness / 2
    const edge = Math.min(thickness * 0.19, 0.003)
    this.loft(
      [
        [0, a, 0, w - 0.005, d - 0.005],
        [0, a - edge, 0, w, d],
        [0, b + edge, 0, w, d],
        [0, b, 0, w - 0.005, d - 0.005],
      ],
      { sides, tone, axis: down },
    )
    if (tilt || cross) {
      for (let i = band; i < this.positions.length; i += 3)
        this.positions[i + 1] += tilt * this.positions[i + 2] + cross * this.positions[i]
    }
  }

  cord(points: number[][], radius: number, tone: number, x = V.Up()) {
    this.loft(
      points.map(([a, b, c]) => [a, b, c, radius, radius]),
      { sides: 6, tone, x },
    )
  }

  finish(binding: Binding) {
    VertexData.ComputeNormals(this.positions, this.indices, this.normals)
    for (let i = 0; i < this.seams.length; i += 2) {
      const a = 3 * this.seams[i],
        b = 3 * this.seams[i + 1]
      for (let c = 0; c < 3; c++) {
        this.normals[a + c] = this.normals[b + c] = (this.normals[a + c] + this.normals[b + c]) * 0.5
      }
    }
    for (let i = 0; i < this.positions.length; i += 3) {
      this.weights[i / 3] ??= this.skin.point(binding, this.positions[i + 1], this.positions[i + 2])
    }
    this.skin.seal()
    this.cavityShade()
    this.seams.length = 0
    return this
  }

  // Bake the local occlusion of concave folds and edges. A neighbour above
  // the tangent plane blocks a portion of light from the hemisphere.
  private cavityShade() {
    const p = this.positions,
      n = this.normals
    const occlusion = new Float32Array(this.weights.length)
    for (let i = 0; i < this.indices.length; i += 3) {
      for (let j = 0; j < 3; j++) {
        const v = this.indices[i + j],
          a = v * 3,
          b = this.indices[i + ((j + 1) % 3)] * 3
        const x = p[b] - p[a],
          y = p[b + 1] - p[a + 1],
          z = p[b + 2] - p[a + 2]
        const projection = (n[a] * x + n[a + 1] * y + n[a + 2] * z) / Math.max(1e-6, Math.hypot(x, y, z))
        occlusion[v] = Math.max(occlusion[v], projection - 0.055)
      }
    }
    for (let i = 0; i < occlusion.length; i++) {
      const shade = 1 - Math.min(0.29, occlusion[i] * 0.43)
      for (let j = 0; j < 3; j++) this.colors[i * 4 + j] *= shade
    }
  }
}

// Spend the existing sleeve rings on the exposed folds. The buried part
// between the shoulder cup and the upper arm is nearly straight.
const armSections = [
  0.328, 0.286, 0.249, 0.232, 0.218, 0.208, 0.197, 0.187, 0.18, 0.173, 0.166,
  0.158, 0.151, 0.143, 0.134, 0.124, 0.114, 0.104, 0.094, 0.084, 0.074, 0.064,
  0.054, 0.044, 0.034, 0.023, 0.011, 0, -0.015, -0.033, -0.055, -0.083, -0.116,
]

function sleeve(isArm: boolean, near: boolean, side: number, lowerGuard = false, cut: LegCut = 'ranger') {
  const cloth = new Pattern(isArm ? 'sleeve' : 'trouser')
  const upper = isArm ? 0.328 : 0.445
  const width = isArm ? 0.072 : 0.096
  const rows: Section[] = []
  const n = near ? 32 : 13
  for (let i = 0; i <= n; i++) {
    const y = isArm && near ? armSections[i] : upper - (i / n) * (upper + 0.116)
    const t = (upper - y) / (upper + 0.116)
    const muscle = 1 + 0.12 * Math.sin(t * 5.3) - 0.04 * t
    const taper = 1 - 0.27 * clamp((-y - 0.039) / 0.055, 0, 1)
    const ease = cut === 'hunter' ? .05 : cut === 'scout' ? .13 : 0
    const slack = ease * Math.exp(-(((y - .065) / .075) ** 2))
    const radius = width * muscle * taper * (1 + slack)
    const front = isArm ? -0.006 : 0.007
    rows.push([
      side * 0.005 * Math.sin(t * Math.PI),
      y,
      front * Math.sin(t * 4),
      radius,
      radius * (isArm ? 0.98 : 1.04),
    ])
  }
  cloth.loft(rows, {
    sides: near ? 18 : 10,
    tone: isArm ? linen : cut === 'hunter' ? 0x282f47 : cut === 'scout' ? 0x413b42 : trouser,
    axis: down,
    gather: near ? 0.061 : 0.041,
    crease: (isArm ? 1 : -1) * (side < 0 ? 0.74 : 1.12),
    sleeveEdge: isArm ? (lowerGuard ? 0.177 : 0.217) : undefined,
  })
  return cloth.finish(isArm ? 'arm' : 'leg')
}

// Dye wear is baked into the bind pose. Damp soil collects in the low
// seams, while raised toe caps and high creases expose the lighter hide.
function weather(leather: Pattern, cut: LegCut, sole: boolean) {
  const p = leather.positions, c = leather.colors
  const dust = cut === 'scout' ? .58 : cut === 'ranger' ? .38 : .2
  for (let i = 0, j = 0; i < p.length; i += 3, j += 4) {
    const x = p[i], y = p[i+1] + (sole ? 0 : .429), z = p[i+2]
    const grain = .5 + .23 * Math.sin(53*x + 62*z) + .27 * Math.cos(41*y - 30*z + 13*x)
    const scuff = sole ? clamp((z - .107) / .066, 0, 1) : clamp((z - .028) / .038, 0, 1)
    const wet = clamp((.123 - y) / .22, 0, 1)
    const wear = grain * (.17 * scuff + dust * wet)
    const shade = 1 - .48 * wet + .13 * grain
    c[j] = c[j] * shade + .43 * wear
    c[j+1] = c[j+1] * shade + .30 * wear
    c[j+2] = c[j+2] * shade + .19 * wear
  }
}

function guards(isArm: boolean, side: number, near: boolean, cut: LegCut = 'ranger') {
  const hidework = new Pattern(),
    metal = new Pattern()
  const sides = near ? 16 : 10
  const rows: Section[] = isArm
    ? [
        [0, -0.059, 0, 0.064, 0.061],
        [0, -0.065, 0, 0.077, 0.074],
        [0, -0.085, 0, 0.076, 0.073],
        [0, -0.121, 0, 0.068, 0.067],
        [0, -0.154, 0, 0.063, 0.063],
        [0, -0.207, 0, 0.057, 0.054],
        [0, -0.241, 0, 0.051, 0.048],
        [0, -0.271, 0, 0.045, 0.041],
        [0, -0.292, 0, 0.046, 0.042],
        [0, -0.302, 0, 0.041, 0.036],
        [0, -0.322, 0, 0.037, 0.034, dark],
        [0, -0.351, 0, 0.035, 0.032, dark],
      ]
    : [
        [0, -0.043, 0, 0.079, 0.075],
        [0, -0.054, 0, 0.091, 0.092],
        [0, -0.094, 0, 0.09, 0.093],
        [0, -0.114, -0.005, 0.083, 0.086],
        [0, -0.142, -0.009, 0.082, 0.088],
        [0, -0.179, -0.011, 0.079, 0.086],
        [0, -0.225, -0.011, 0.068, 0.077],
        [0, -0.273, -0.012, 0.06, 0.066],
        [0, -0.301, -0.009, 0.056, 0.062],
        [0, -0.318, -0.004, 0.061, 0.067],
        [0, -0.332, -0.003, 0.055, 0.062, dark],
        [0, -0.356, 0, 0.054, 0.063],
        [0, -0.369, 0, 0.059, 0.066],
        [0, -0.381, 0, 0.054, 0.064],
        [0, -0.418, 0, 0.053, 0.066],
        [0, -0.446, 0, 0.051, 0.063],
      ]
  const hunter = cut === 'hunter', scout = cut === 'scout'
  if (!isArm) {
    for (const row of rows) {
      const calf = clamp((row[1] + .32) / .19, 0, 1)
      row[3] *= 1 + calf * (hunter ? .105 : scout ? -.054 : 0)
      row[4] *= 1 + calf * (hunter ? .064 : scout ? -.045 : 0)
      if (hunter && row[1] > -.1) row[1] += .018
      if (scout && row[1] > -.1) row[1] -= .014
    }
  }
  const shaft = hunter ? 0x34272a : scout ? 0x765035 : boot
  hidework.loft(rows, { sides, tone: isArm ? hide : shaft, axis: down, gather: isArm ? .013 : scout ? .055 : .036 })
  if (isArm) {
    hidework.belt(-0.087, 0.079, 0.078, 0.031, dark, sides)
    hidework.belt(-0.271, 0.05, 0.047, 0.034, dark, sides)
    metal.belt(-0.073, 0.081, 0.079, 0.009, gilt, sides)
    metal.belt(-0.282, 0.051, 0.048, 0.008, gilt, sides)
    if (near) {
      // Embossed brass lozenges on both sides of the leather arm guard.
      for (const j of [-1, 1]) {
        const mark = (angle: number, y: number) => {
          const r = 0.089 + y * 0.148
          return [j * Math.cos(angle) * r, y, Math.sin(angle) * r]
        }
        const a = mark(0, -0.104),
          b = mark(0, -0.237)
        for (const s of [-1, 1])
          metal.cord(
            [a, mark(s * 0.33, -0.144), mark(s * 0.54, -0.177), mark(s * 0.28, -0.212), b],
            0.0024,
            gilt,
            front,
          )
        metal.cord(
          [mark(-0.15, -0.163), mark(0, -0.147), mark(0.15, -0.163), mark(0, -0.204), mark(-0.15, -0.163)],
          0.0027,
          brass,
          front,
        )
        for (const s of [-1, 1])
          hidework.cord(
            [mark(s * 0.92, -0.112), mark(s * 0.9, -0.16), mark(s * 0.88, -0.2), mark(s * 0.87, -0.235)],
            0.0016,
            0x986847,
            front,
          )
      }
      metal.belt(-0.107, 0.073, 0.071, 0.005, brass, sides)
      metal.belt(-0.241, 0.053, 0.051, 0.0045, brass, sides)
    }
  } else {
    // Equal topology across cuts. Hunters have a broad reinforced cuff;
    // scouts tie crossed linen wraps, rangers wear two narrower straps.
    const cuff = hunter ? -.056 : scout ? -.091 : -.074
    const rim = hunter ? .107 : scout ? .091 : .096
    const strap = hunter ? 0x865332 : scout ? 0xc49a62 : 0x573027
    const cross = side * (scout ? .61 : hunter ? .07 : .22)
    const bands = [
      [scout ? -.18 : -.152, hunter ? .096 : scout ? .084 : .087, hunter ? .105 : .098, .19, cross],
      [scout ? -.234 : -.269, .068, .081, -.2, -cross],
      [-.374, .063, .07, 0, 0],
    ]
    hidework.belt(cuff, rim, rim + .002, hunter ? .055 : .04, hunter ? 0x694432 : hide, sides)
    metal.belt(cuff + (hunter ? .021 : .012), rim + .001, rim + .003,
      hunter ? .011 : .006, scout ? 0x9a7248 : brass, sides)
    for (const [y, w, d, tilt, slope] of bands) {
      const ankle = y === -.374
      const start = hidework.positions.length
      hidework.belt(y, w, d, ankle ? .03 : scout ? .034 : .025, ankle ? hide : strap, sides, tilt, slope)
      // A diagonal band spans more than one calf section. Fit both the
      // buckle and bevel to the shaft taper, including its offset at the back.
      const fit = (p: number[], i: number) => {
        const h = p[i+1]
        let j = 1
        while (j < rows.length - 1 && h < rows[j][1]) j++
        const hi = rows[j-1], lo = rows[j]
        const t = clamp((h - hi[1]) / (lo[1] - hi[1]), 0, 1)
        const gap = scout && slope * side < 0 ? .008 : .004
        p[i] *= (hi[3] + (lo[3] - hi[3]) * t + gap) / w
        p[i+2] *= (hi[4] + (lo[4] - hi[4]) * t + gap) / d
        p[i+2] += hi[2] + (lo[2] - hi[2]) * t
      }
      for (let i = start; i < hidework.positions.length; i += 3) fit(hidework.positions, i)
      if (near) {
        const at = (i: number, j: number) => {
          const p = [side * (w + .002), y + i + j * tilt + side * w * slope, j]
          fit(p, 0)
          return p
        }
        const a = at(0.019, -0.016),
          b = at(0.019, 0.016),
          c = at(-0.019, 0.016),
          d = at(-0.019, -0.016)
        metal.cord([a, b, c, d, a], 0.0037, gilt, V.Right())
        metal.cord([at(0, -0.016), at(0, 0.011)], 0.0025, brass, V.Right())
      }
    }
    if (near) {
      // Raised back seam under the straps.
      hidework.cord(
        [
          [0, -0.089, -0.094],
          [0, -0.167, -0.098],
          [0, -0.243, -0.087],
          [0, -0.33, -0.066],
          [0, -0.409, -0.069],
        ],
        0.0031,
        welt,
        V.Right(),
      )
      for (const j of [-1, 1]) {
        hidework.cord(
          [
            [j * 0.057, -0.093, -0.067],
            [j * 0.038, -0.175, -0.087],
            [j * 0.024, -0.225, -0.086],
            [j * 0.008, -0.293, -0.073],
          ],
          0.0034,
          dark,
          V.Right(),
        )
      }
    }
  }
  if (!isArm) weather(hidework, cut, false)
  const binding = isArm ? 'arm' : 'leg'
  return { leather: hidework.finish(binding), brass: metal.finish(binding) }
}

// A boot is lofted from heel to toe with a separate flat sole, raised heel,
// welt and instep. Its local origin is the ankle rather than the sole.
function shoe(side: number, near: boolean, cut: LegCut) {
  const leather = new Pattern()
  const sides = near ? 16 : 10
  const sections: Section[] = [
    [0, -0.02, -0.085, 0.006, 0.019],
    [0, -0.013, -0.078, 0.042, 0.052],
    [0, -0.001, -0.061, 0.056, 0.071],
    [0, 0.001, -0.027, 0.06, 0.073],
    [0, 0.005, 0.008, 0.06, 0.077],
    [0, -0.008, 0.041, 0.059, 0.065],
    [0, -0.019, 0.066, 0.061, 0.054],
    [0, -0.024, 0.097, 0.068, 0.051],
    [0, -0.031, 0.129, 0.073, 0.044],
    [-side * 0.004, -0.031, 0.16, 0.07, 0.042],
    [-side * 0.012, -0.03, 0.188, 0.055, 0.035],
    [-side * 0.018, -0.027, 0.206, 0.03, 0.025],
    [-side * 0.02, -0.026, 0.214, 0.002, 0.009],
  ]
  // Widen the hunter's forefoot into a box toe. A light scout shoe
  // tapers early towards the big toe. Keep the ball pivot, heel, contact
  // plane and maximum reach unchanged in both levels of detail.
  const hunter = cut === 'hunter', scout = cut === 'scout'
  const upper = hunter ? 0x49302a : scout ? 0x6d442c : boot
  for (const row of sections) {
    const z = row[2]
    const ball = clamp((z - .055) / .07, 0, 1)
    const toe = clamp((z - .145) / .055, 0, 1)
    row[3] *= 1 + (hunter ? .12 * ball + .45 * toe : scout ? -.1 * ball - .14 * toe : 0)
    row[0] += side * toe * (hunter ? .01 : scout ? -.005 : 0)
    // Turn the rounded upper under the raised toe welt. Leaving the
    // original small end cap at instep height opens a horizontal slit.
    if (z > .2) {
      row[1] -= z > .21 ? .016 : .004
      row[4] += z > .21 ? .012 : .002
    }
    const crown = ball * (hunter ? .006 : scout ? -.003 : .001)
    row[1] += crown
    row[4] += crown
    if (z >= .129) row[5] = hunter ? 0x755039 : scout ? 0x855737 : 0x54382c
  }
  leather.loft(sections, { sides, tone: upper, axis: front, square: hunter ? .68 : scout ? .95 : .82, gather: .025 })
  const sole: Section[] = sections.map(([x, , z, w]) => {
    const up = Math.max(0, z - 0.142) ** 2 * 2.7 + Math.max(0, 1 - Math.abs(z - 0.042) * 20) * 0.012
    return [x, -0.081 + up, z, w + 0.004, 0.017]
  })
  leather.loft(sole, { sides, tone: 0x201a1a, square: 0.43, axis: front })
  if (near) {
    leather.loft(
      sole.map(([x, y, z, w]) => [x, y + 0.013, z, w + 0.0005, 0.0024]),
      {
        sides,
        tone: hunter ? 0x916541 : scout ? 0x604230 : 0x533328,
        square: 0.69,
        axis: front,
      },
    )
    leather.loft(
      [
        [0, -0.095, -0.077, 0.036, 0.007],
        [0, -0.095, -0.054, 0.055, 0.007],
        [0, -0.095, 0.003, 0.053, 0.007],
        [0, -0.095, 0.018, 0.043, 0.007],
      ],
      {
        sides: 12,
        tone: dark,
        square: 0.44,
        axis: front,
      },
    )
    // Reinforced heel counter and the curved seam joining the vamp.
    for (const j of [-1, 1]) {
      leather.cord(
        [
          [0, 0.013, -0.084],
          [j * 0.037, 0.007, -0.08],
          [j * 0.054, -0.012, -0.064],
          [j * 0.06, -0.035, -0.033],
          [j * 0.057, -0.066, 0.009],
        ],
        0.0036,
        dark,
        V.Up(),
      )
    }
    for (let n = 0; n < 3; n++) {
      const z = 0.048 + n * 0.019,
        y = 0.044 - n * 0.013
      leather.cord(
        [
          [-0.04, y - 0.011, z],
          [0, y + 0.009, z + 0.004],
          [0.04, y - 0.011, z + 0.008],
        ],
        0.0037,
        scout ? 0xb68954 : welt,
        front,
      )
    }
  }
  weather(leather, cut, true)
  return leather.finish('shoe')
}

function glove(side: number, near: boolean) {
  const leather = new Pattern()
  const draw = side === 1
  // Leave a 44 mm bore for the leather-wrapped handle. On the other
  // hand the index and middle fingertips hook the string either side of the nock.
  const x = side * (draw ? 0.034 : 0.043)
  leather.loft(
    [
      [x, 0.052, 0, 0.01, 0.013],
      [x, 0.043, 0, 0.018, 0.025],
      [x, 0.032, -0.006, 0.022, 0.037],
      [x, 0.016, -0.01, 0.024, 0.042],
      [x, 0, -0.012, 0.022, 0.043],
      [x, -0.018, -0.014, 0.023, 0.043],
      [x, -0.035, -0.008, 0.02, 0.032],
      [x, -0.046, -0.004, 0.016, 0.025],
      [x, -0.054, -0.003, 0.013, 0.021],
      [x, -0.06, -0.003, 0.004, 0.011, dark],
    ],
    { sides: near ? 14 : 8, tone: boot, axis: down, square: 0.77, gather: 0.019 },
  )
  for (let i = 0; i < 4; i++) {
    const y = (draw ? [0.024, -0.013, -0.033, -0.052] : [0.029, 0.008, -0.013, -0.032])[i]
    const r = [0.0116, 0.0119, 0.0111, 0.0098][i]
    const end = (draw ? 0.014 : 0.035) * (i === 3 ? 0.79 : 1)
    const finger: Section[] = [
      [side * 0.052, y, 0.006, r * 0.76, 0.009, dark],
      [side * 0.049, y + 0.001, 0.016, r, 0.013],
      [side * 0.042, y + 0.002, 0.025, r * 1.04, 0.014],
      [side * 0.034, y + 0.003, 0.032, r, 0.012],
      [side * 0.022, y + 0.002, 0.036, r * 0.91, 0.011, boot],
      [side * 0.011, y + 0.001, 0.037, r, 0.0125],
      [side * 0.001, y, 0.036, r, 0.012],
      [-side * end * 0.66, y, 0.027, r * 0.91, 0.01, boot],
      [-side * end * 0.93, y - 0.001, 0.015, r * 0.95, 0.011],
      [-side * end, y - 0.003, 0.004, r * 0.89, 0.01],
      [-side * end * 0.93, y - 0.005, -0.007, r * 0.7, 0.008],
      [-side * end * 0.86, y - 0.006, -0.011, r * 0.28, 0.003],
    ]
    leather.loft(near ? finger : finger.filter((_, j) => j % 2 === 0 || j === 11), {
      sides: near ? 10 : 6,
      tone: i % 2 ? 0x643e2b : hide,
      x: V.Up(),
      digit: draw ? i : undefined,
    })
    if (near && i < 3) {
      const ridge = x + side * (Math.abs(y) > 0.022 ? 0.021 : 0.023)
      leather.cord(
        [
          [x + side * 0.012, y * 0.54, -0.036],
          [ridge, y * 0.78, -0.013],
          [x + side * 0.018, y, 0.011],
        ],
        0.0015,
        0x825539,
        V.Up(),
      )
    }
  }
  leather.loft(
    [
      [x, -0.012, -0.031, 0.013, 0.012],
      [x, 0.004, -0.038, 0.02, 0.018],
      [side * 0.028, 0.019, -0.039, 0.018, 0.017],
      [side * 0.012, 0.03, -0.038, 0.015, 0.014, boot],
      [0, 0.039, -0.037, 0.015, 0.014],
      [-side * 0.012, 0.042, -0.033, 0.013, 0.013],
      [-side * 0.022, 0.042, -0.027, 0.012, 0.012],
      [-side * 0.026, 0.041, -0.021, 0.005, 0.007],
    ],
    { sides: near ? 12 : 8, tone: hide, x: V.Up(), digit: draw ? 4 : undefined },
  )
  return leather.finish('hand')
}

function wardrobe(near: boolean) {
  return [-1, 1].map(side => {
    const legs = (cut: LegCut) => ({
      thigh: sleeve(false, near, side, false, cut),
      boot: shoe(side, near, cut),
      legwear: guards(false, side, near, cut),
    })
    return {
      hunter: legs('hunter'),
      ranger: legs('ranger'),
      scout: legs('scout'),
      arm: sleeve(true, near, side),
      guardedArm: sleeve(true, near, side, true),
      glove: glove(side, near),
      vambrace: guards(true, side, near),
    }
  })
}

type Wardrobe = ReturnType<typeof wardrobe>
// Only CPU patterns are shared. Stream.append consumes the scratch skin
// matrices synchronously, and each match owns its own GPU buffers.
let nearbyPatterns: Wardrobe | undefined
let distantPatterns: Wardrobe | undefined

function pieces(set: Wardrobe, finish: Finish) {
  // All three leg cuts share the same ring counts and index budget.
  return set.flatMap((s) =>
    finish === 'cloth'
      ? [s.ranger.thigh, s.arm]
      : finish === 'leather'
        ? [s.ranger.legwear.leather, s.vambrace.leather, s.ranger.boot, s.glove]
        : [s.ranger.legwear.brass, s.vambrace.brass],
  )
}

// Cross-section of a doubled sling, in millimetres. The recessed stitch
// channels and rolled edges share the leather surface, including its UVs.
const edging = [
  [-33, -4, 0x38231f],
  [-34, 1, 0x45291f],
  [-32, 5, 0x7e4c32],
  [-29, 6, 0x965739],
  [-27, 4, 0x40231b],
  [-25, 5, 0xc4864e],
  [-23, 4, 0x542e1d],
  [-17, 5, 0x76452e],
  [0, 6, 0x834e32],
  [17, 5, 0x76452e],
  [23, 4, 0x542e1d],
  [25, 5, 0xc4864e],
  [27, 4, 0x40231b],
  [29, 6, 0x965739],
  [32, 5, 0x7e4c32],
  [34, 1, 0x45291f],
  [33, -4, 0x38231f],
  [28, -6, 0x311e19],
  [-28, -6, 0x311e19],
]
const steps = 3
const rings = 12 * steps + 1
const ring = edging.length

/** Reuse a single bent leather strip for every archer. Frame the middle
 * against the quiver axis, then untwist it as it rolls over the shoulder. */
class Sling {
  readonly colors: number[] = []
  readonly uv: number[] = []
  readonly indices: Uint16Array
  readonly positions = new Float32Array(rings * ring * 3)
  readonly normals = new Float32Array(this.positions.length)
  private readonly spine = Array.from({ length: rings }, () => new V())

  constructor() {
    const triangles: number[] = []
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < ring; j++) {
        const [x, , tint] = edging[j]
        const thread = Math.abs(x) === 25
        const tone = thread && i % 2 ? 0.58 : 1
        this.colors.push(
          ((tint >> 16) * tone) / 255,
          (((tint >> 8) & 255) * tone) / 255,
          ((tint & 255) * tone) / 255,
          1,
        )
        this.uv.push(0.5 + x * 0.003, (2 * i) / (rings - 1))
        if (i === rings - 1) continue
        const a = i * ring + j,
          b = i * ring + ((j + 1) % ring)
        triangles.push(a, a + ring, b, b, a + ring, b + ring)
      }
    }
    this.indices = garmentIndices(this.positions.length / 3, triangles)
  }

  fit(path: V[], axis: V, shoulder: V, scale: number) {
    if ((path.length - 1) * steps + 1 !== rings) throw Error('Sling anchor count mismatch')
    const line = this.spine
    for (let i = 0; i < path.length - 1; i++) {
      for (let j = 0; j < steps; j++) {
        line[i * steps + j].copyFrom(
          V.CatmullRom(
            path[Math.max(0, i - 1)],
            path[i],
            path[i + 1],
            path[Math.min(path.length - 1, i + 2)],
            j / steps,
          ),
        )
      }
    }
    line[rings - 1].copyFrom(path[path.length - 1])
    const hint = new V(),
      tangent = new V(),
      across = new V(),
      outer = new V()
    let k = 0
    for (let i = 0; i < rings; i++) {
      const p = line[i]
      line[Math.min(rings - 1, i + 1)].subtractToRef(line[Math.max(0, i - 1)], tangent)
      V.LerpToRef(axis, shoulder, clamp((i / steps - 7.1) / 2.8, 0, 1), hint)
      V.CrossToRef(hint, tangent, outer)
      outer.normalize()
      V.CrossToRef(tangent, outer, across)
      across.normalize()
      for (let j = 0; j < ring; j++) {
        const x = edging[j][0] * scale * 0.001
        const z = edging[j][1] * scale * 0.001
        this.positions[k++] = p.x + x * across.x + z * outer.x
        this.positions[k++] = p.y + x * across.y + z * outer.y
        this.positions[k++] = p.z + x * across.z + z * outer.z
      }
    }
    garmentNormals(this.positions, this.indices, this.normals)
  }

  // Seat the buckle on the actual strap, keeping the tongue clear of the
  // central ridge even where the shoulder rolls forward during a draw.
  hardware(scale: number) {
    const at = (row: number, col: number, lift: number) => {
      const i = (row * ring + col) * 3
      return V.FromArray(this.positions, i).addInPlace(
        V.FromArray(this.normals, i).scaleInPlace(lift * scale),
      )
    }
    const lower = 7 * steps,
      upper = 8 * steps
    return {
      buckle: [at(lower, 2, 0.003), at(lower, 14, 0.003), at(upper, 14, 0.003), at(upper, 2, 0.003)],
      tongue: [at(lower, 8, 0.007), at(upper, 8, 0.007)],
      rivets: [
        at(5 * steps, 7, 0.002),
        at(5 * steps, 9, 0.002),
        at(upper + 1, 8, 0.002),
        at(rings - 1 - steps, 7, 0.002),
        at(rings - 1 - steps, 9, 0.002),
      ],
    }
  }
}

type Piece = Pattern | Sling

/** One persistent vertex stream per material. UVs, colors and topology only
 * change on a visibility or detail-level transition. Only the used range moves. */
class Stream {
  readonly mesh: Mesh
  private readonly positions: Float32Array
  private readonly normals: Float32Array
  private readonly colors: Float32Array
  private readonly uv: Float32Array
  private readonly indices: Uint16Array
  private readonly order: Piece[] = []
  private readonly owners: number[] = []
  private vertices = 0
  private items = 0
  private index = 0
  private dirty = false

  constructor(
    scene: Scene,
    light: Lighting,
    glow: GlowLayer,
    finish: Finish,
    high: Wardrobe,
    actors: number,
    sling: Sling,
  ) {
    const list: Piece[] = pieces(high, finish)
    if (finish === 'leather') list.push(sling)
    const capacity = actors * list.reduce((n, piece) => n + piece.positions.length / 3, 0)
    if (capacity > 65535) throw Error('Limb vertex range exceeded')
    this.positions = new Float32Array(capacity * 3)
    this.normals = new Float32Array(capacity * 3)
    this.colors = new Float32Array(capacity * 4)
    this.uv = new Float32Array(capacity * 2)
    this.indices = new Uint16Array(actors * list.reduce((n, piece) => n + piece.indices.length, 0))
    const mesh = (this.mesh = new Mesh('archer ' + finish, scene))
    const data = new VertexData()
    data.positions = this.positions
    data.normals = this.normals
    data.uvs = this.uv
    data.colors = this.colors
    data.indices = this.indices
    data.applyToMesh(mesh, true)
    mesh.material = light.surface(finish)
    mesh.isPickable = false
    mesh.alwaysSelectAsActiveMesh = true
    mesh.doNotSyncBoundingInfo = true
    light.cast(mesh)
    glow.addIncludedOnlyMesh(mesh)
  }

  begin() {
    this.vertices = this.items = this.index = 0
    this.dirty = false
  }

  private reserve(piece: Piece, actorId: number) {
    const base = this.vertices
    this.vertices += piece.positions.length / 3
    if (this.dirty || this.order[this.items] !== piece || this.owners[this.items] !== actorId) {
      this.dirty = true
      this.order[this.items] = piece
      this.owners[this.items] = actorId
      this.uv.set(piece.uv, base * 2)
      this.colors.set(piece.colors, base * 4)
      // Store the owner in the stream only. Templates are shared by all actors.
      const alpha = 1 - (actorId + 1) / 16
      const end = this.vertices * 4
      if (actorId && piece instanceof Pattern && piece.cloth) {
        const dyes = piece.cloth === 'trouser' ? trouserDyes : sleeveDyes
        const [red, green, blue] = dyes[actorId]
        for (let i = base * 4; i < end; i += 4) {
          this.colors[i] *= red
          this.colors[i + 1] *= green
          this.colors[i + 2] *= blue
        }
      }
      for (let i = base * 4 + 3; i < end; i += 4) this.colors[i] = alpha
      for (let i = 0; i < piece.indices.length; i++) this.indices[i + this.index] = piece.indices[i] + base
    }
    this.items++
    this.index += piece.indices.length
    return base
  }

  attach(piece: Sling, actorId: number) {
    const offset = this.reserve(piece, actorId) * 3
    this.positions.set(piece.positions, offset)
    this.normals.set(piece.normals, offset)
  }

  append(piece: Pattern, pose: Palette, actorId: number) {
    const base = this.reserve(piece, actorId)
    const p = piece.positions,
      n = piece.normals,
      folds = piece.corrections,
      m = piece.skin.evaluate(pose)
    const vertices = this.positions,
      normals = this.normals
    for (let i = 0, j = base * 3; i < p.length; i += 3, j += 3) {
      const k = piece.weights[i / 3]
      const y = p[i + 1],
        a = n[i],
        c = n[i + 2]
      let x = p[i],
        z = p[i + 2],
        b = n[i + 1]
      if (folds.length) {
        const inward = Math.max(0, a * pose.innerX + c * pose.innerZ)
        const compression = pose.compression * inward * inward
        const factor = 1 + folds[(i / 3) * 2] * compression
        x *= factor
        z *= factor
        b -= folds[(i / 3) * 2 + 1] * compression
      }
      vertices[j] = m[k] * x + m[k + 3] * y + m[k + 6] * z + m[k + 9]
      vertices[j + 1] = m[k + 1] * x + m[k + 4] * y + m[k + 7] * z + m[k + 10]
      vertices[j + 2] = m[k + 2] * x + m[k + 5] * y + m[k + 8] * z + m[k + 11]
      normals[j] = m[k] * a + m[k + 3] * b + m[k + 6] * c
      normals[j + 1] = m[k + 1] * a + m[k + 4] * b + m[k + 7] * c
      normals[j + 2] = m[k + 2] * a + m[k + 5] * b + m[k + 8] * c
    }
  }

  flush() {
    const mesh = this.mesh
    // A shorter frame can shift the offsets of any subsequently restored tails.
    this.order.length = this.owners.length = this.items
    mesh.setEnabled(this.vertices > 0)
    if (!this.vertices) return
    if (this.dirty) {
      mesh.updateVerticesData('uv', this.uv)
      mesh.updateVerticesData('color', this.colors)
      mesh.updateIndices(this.indices, 0, true)
    }
    mesh.subMeshes[0].indexCount = this.index
    mesh.geometry!.updateVerticesDataDirectly('position', this.positions.subarray(0, 3 * this.vertices), 0)
    mesh.geometry!.updateVerticesDataDirectly('normal', this.normals.subarray(0, 3 * this.vertices), 0)
  }
}

export class Limbs {
  private readonly cloth: Stream
  private readonly leather: Stream
  private readonly brass: Stream
  private readonly high = (nearbyPatterns ??= wardrobe(true))
  private readonly low = (distantPatterns ??= wardrobe(false))
  private readonly nearby: boolean[] = []
  private readonly pose = new Palette()
  private readonly sling = new Sling()

  constructor(
    scene: Scene,
    light: Lighting,
    glow: GlowLayer,
    private game: GameSimulation,
  ) {
    const stream = (finish: Finish) =>
      new Stream(scene, light, glow, finish, this.high, game.actors.length, this.sling)
    this.cloth = stream('cloth')
    this.leather = stream('leather')
    this.brass = stream('brass')
  }

  begin(): void {
    this.cloth.begin()
    this.leather.begin()
    this.brass.begin()
  }

  private outfit(actor: Actor, side: number) {
    // A detail switch rebuilds the shared index, colour and UV streams.
    // Keep the high-detail kit until the opponent has taken a full step
    // away. Otherwise small changes in the chase distance resend all three.
    const radius = this.nearby[actor.id] ? 8.6 : 8
    const near = distanceSq(this.game.actors[0], actor) < radius * radius
    this.nearby[actor.id] = near
    const set = near ? this.high : this.low
    return set[side < 0 ? 0 : 1]
  }

  harness(actor: Actor, path: V[], axis: V, shoulder: V, scale: number) {
    this.sling.fit(path, axis, shoulder, scale)
    this.leather.attach(this.sling, actor.id)
    return this.sling.hardware(scale)
  }

  leg(actor: Actor, side: number, hip: V, knee: V, ankle: V, toe: Quaternion, scale: number): void {
    const gear = this.outfit(actor, side)[legCuts[actor.id]]
    const right = new V(Math.cos(actor.yaw), 0, -Math.sin(actor.yaw))
    const y = V.Up().applyRotationQuaternionInPlace(toe)
    this.pose.bend(hip, knee, ankle, right, scale, 0.445, 0.429, y)
    this.cloth.append(gear.thigh, this.pose, actor.id)
    this.leather.append(gear.legwear.leather, this.pose, actor.id)
    this.brass.append(gear.legwear.brass, this.pose, actor.id)
    const x = V.Right().applyRotationQuaternionInPlace(toe)
    const z = V.Forward().applyRotationQuaternionInPlace(toe)
    const floor = (0.102 * y.y + Math.max(0.079 * z.y, -0.191 * z.y)) * scale
    const origin = new V(ankle.x, Math.max(ankle.y, floor + 0.002), ankle.z)
    this.pose.shoe(origin, x, y, z, scale)
    this.leather.append(gear.boot, this.pose, actor.id)
  }

  arm(actor: Actor, side: number, shoulder: V, elbow: V, hand: V, axis: V, scale: number, lowerGuard = false): void {
    const gear = this.outfit(actor, side)
    const right = new V(Math.cos(actor.yaw), 0, -Math.sin(actor.yaw))
    // The knife can point straight ahead. Roll its knuckles down so the
    // wrist frame remains well defined as the blade crosses that axis.
    const fwd = new V(-right.z, actor.role === 'assassin' ? -0.8 : 0, right.x)
    const x = V.Cross(axis, fwd).normalize()
    const z = V.Cross(x, axis).normalize()
    const wrist = hand.add(x.scale(side * 0.041 * scale)).subtractInPlace(z.scale(0.025 * scale))
    this.pose.bend(shoulder, elbow, wrist, right, scale, 0.328, 0.342, z.negate())
    this.cloth.append(lowerGuard ? gear.guardedArm : gear.arm, this.pose, actor.id)
    this.leather.append(gear.vambrace.leather, this.pose, actor.id)
    this.brass.append(gear.vambrace.brass, this.pose, actor.id)
    const elapsed = COOLDOWN - actor.cooldown
    const release =
      actor.role !== 'archer' || side < 0 || !actor.cooldown
        ? 0
        : clamp((elapsed + 0.011) / 0.045, 0, 1) * clamp((COOLDOWN - elapsed) / 0.15, 0, 1)
    this.pose.hand(hand, x, axis, z, scale, release)
    this.leather.append(gear.glove, this.pose, actor.id)
  }

  flush(): void {
    this.cloth.flush()
    this.leather.flush()
    this.brass.flush()
  }
}
