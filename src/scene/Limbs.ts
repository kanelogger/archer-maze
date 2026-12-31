import type { Scene } from '@babylonjs/core/scene'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { clamp, distanceSq } from '../core/math'
import type { GameSimulation } from '../core/GameSimulation'
import type { Actor } from '../core/types'
import { COOLDOWN, MAX_CHARGE } from '../config/balance'
import { Palette, Skin, perpendicular, type Binding } from './LimbSkin'
import { Baldric, patterns, type Doublet, type Spine } from './Doublet'
import { garmentIndices, garmentNormals } from './GarmentNormals'
import type { Lighting } from './Lighting'

type LegCut = 'hunter' | 'ranger' | 'scout' | 'assassin'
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
const linen = 0x28313d,
  trouser = 0x202b43
const hide = 0x47302b,
  boot = 0x402a20,
  dark = 0x2c1c1b,
  welt = 0x52362b
const brass = 0x966741,
  gilt = 0xcda46a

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
        const t = j / sides
        let angle = 2 * Math.PI * t
        if (sleeveEdge && sides > 16) {
          // Concentrate a few threads on either side of the outer seam.
          // The remaining panels keep a wide, smooth light response.
          const side = Math.sign(crease)
          const centre = (1 - .5 * side) * Math.PI
          const delta = angle - centre
          angle -= .83 * delta * Math.exp(-((delta / .52) ** 2)) +
            side * .19 * Math.sin(7 * p.y + .71)
        }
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
          const slope = (w * (relief(bias + 0.002) - relief(bias - 0.002))) / 0.004
          // Free cloth hangs away from the arm as the bow rises. Taper
          // this displacement to zero under the guard and at the cuff.
          const hang = sleeveEdge
            ? .011 * clamp((sleeveEdge - p.y) / .079, 0, 1) * clamp((p.y + .077) / .085, 0, 1)
            : 0
          this.corrections.push(inset, slope, hang)
          crimp -= 0.05 * Math.exp(-(((p.y + sx * 0.076 * crease - 0.162) / 0.021) ** 2)) * (1 - compression)
          if (sleeveEdge) {
            // Continuous twill over the deltoid. A longitudinal seam runs
            // down the outside. Only the gusset under the guard gathers
            // into a roll. Repeating rings read as inflated arm segments.
            const hem = p.y - sleeveEdge + 0.008 * sx * sx - 0.006 * cz
            const gather = hem + .019 * Math.sin(2 * angle + crease)
            const tuck = clamp((hem + 0.008) / 0.028, 0, 1)
            const pleat = (v: number, width: number) => Math.exp(-((v / width) ** 2))
            const roll = pleat(gather + .018, .013)
            const welt = pleat(gather + .034, .009)
            const bunch = .2 + .8 * Math.max(0, Math.cos(2 * angle - crease))
            const facing = Math.sign(crease)
            const seam = cz - .19 * Math.sin(7 * p.y + .71)
            const outer = Math.max(0, facing * sx)
            const piping = outer * pleat(seam, .043)
            const ditch = outer * pleat(Math.abs(seam) - .061, .054)
            // Stresses fan out from the elbow. A long diagonal crosses
            // the triceps and dies out before reaching the inner crease.
            const diagonal = p.y - .108 + .117 * sx * crease + .027 * Math.sin(2 * angle + .65)
            const ridge = pleat(diagonal + .022, .028) - .92 * pleat(diagonal, .013)
            const elbow = p.y - .017 - .059 * sx * crease + .034 * cz
            const fold = pleat(elbow - .025, .024) - .97 * pleat(elbow, .013)
            const tension = clamp(.48 + .44 * cz + .32 * outer, 0, 1)
            const ridge2 = pleat(diagonal - .085, .019) - .74 * pleat(diagonal - .066, .014)
            const cloth = (1 - tuck) * ((.107 * ridge + .072 * ridge2) * (.98 - .6 * tension) +
              .104 * fold * tension)
            crimp = .62 * crimp - .129 * tuck + (.081 * roll - .05 * welt) * bunch +
              cloth + .037 * piping - .026 * ditch
            shade = 1 - .29 * tuck - .132 * pleat(hem, .013) - .052 * welt * bunch +
              1.21 * cloth - .128 * ditch + (.23 + .08 * Math.cos(p.y * 267)) * piping
          }
        }
        if (digit !== undefined && digit < 4) {
          // A worn strip runs down each pad. The welt turns towards the
          // nail at the tip, while the two flexion creases retain dye.
          // This is baked in the skin, so it follows the bending fingers.
          const station = k / (rows.length - 1)
          const edge = Math.abs(sx) + .055 * Math.sin(11 * station + digit * .8)
          const seam = Math.exp(-(((edge - .81) / .066) ** 2))
          const path = station - .027 * sx - .008 * digit
          const pinch = Math.exp(-(((path - .26) / .049) ** 2)) +
            Math.exp(-(((path - .56) / .052) ** 2))
          const rub = Math.max(0, 1 - 1.7 * edge) * (.67 + .33 * Math.cos(17 * station + digit))
          crimp += .041 * seam - .037 * pinch
          shade *= .94 - .174 * pinch + .222 * rub + (.091 + .074 * Math.cos(45 * station)) * seam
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
      if (crease) this.corrections.push(0, 0, 0)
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
  .354, .34, 0.328, .307, 0.286, .268, 0.249, 0.232, 0.218, 0.208, 0.197, 0.187, 0.18, 0.173, 0.166,
  0.158, 0.151, 0.143, 0.134, 0.124, 0.114, 0.104, 0.094, 0.084, 0.074, 0.064,
  0.054, 0.044, 0.034, 0.025, 0.015, 0.006, -.004, -.013, -.022, -.031, -.040, -.049, -.059, -.076, -.116,
]

function sleeve(isArm: boolean, near: boolean, side: number, lowerGuard = false, cut: LegCut = 'ranger') {
  const cloth = new Pattern(isArm ? 'sleeve' : 'trouser')
  const upper = isArm ? 0.328 : 0.445
  const width = isArm ? .067 : .086
  const rows: Section[] = []
  const n = near ? isArm ? armSections.length - 1 : 32 : 13
  for (let i = 0; i <= n; i++) {
    const y = isArm && near ? armSections[i] : upper - (i / n) * (upper + 0.116)
    const t = (upper - y) / (upper + 0.116)
    const muscle = 1 + 0.12 * Math.sin(t * 5.3) - 0.04 * t
    const taper = 1 - 0.27 * clamp((-y - 0.039) / 0.055, 0, 1)
    const ease = cut === 'hunter' ? .073 : cut === 'scout' ? .16 : cut === 'assassin' ? -.022 : .034
    const slack = ease * Math.exp(-(((y - .065) / .075) ** 2))
      + (isArm ? .18 * Math.exp(-(((y + .016) / .042) ** 2)) : 0)
    // The upper thigh is gathered under the belt. Without this taper
    // its end cap can emerge above the skirt on a raised or crossed leg.
    const seat = isArm ? 1 - .28 * clamp((y - .323) / .031, 0, 1) : 1 - .49 * clamp((y - .306) / .133, 0, 1) ** 2
    let radius = width * muscle * taper * (1 + slack) * seat
    let profile = 1.04
    if (isArm) {
      // Use a fitted anatomical section instead of a uniform tube. The
      // biceps, rear triceps and point of the elbow have different peaks.
      const bell = (at: number, size: number) => Math.exp(-(((y - at) / size) ** 2))
      const cap = bell(.28, .081), upperArm = bell(.157, .097), elbow = bell(-.023, .05)
      const bundle = bell(-.05, .024)
      radius = (.054 + .027 * cap + .0155 * upperArm + .007 * elbow + .005 * bundle) *
        (1 + .32 * slack) * seat * taper
      profile = .952 + .109 * upperArm + .046 * elbow
    }
    const front = isArm ? -0.006 : 0.007
    rows.push([
      side * 0.005 * Math.sin(t * Math.PI),
      y,
      front * Math.sin(t * 4),
      radius,
      radius * profile,
    ])
  }
  cloth.loft(rows, {
    sides: near ? isArm ? 28 : 18 : 10,
    tone: isArm ? cut === 'assassin' ? 0x272e40 : linen
      : cut === 'hunter' ? 0x282f47 : cut === 'scout' ? 0x413b42 : cut === 'assassin' ? 0x282731 : trouser,
    axis: down,
    gather: near ? isArm ? .082 : .061 : .043,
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
  const hunter = cut === 'hunter', scout = cut === 'scout', runner = cut === 'assassin'
  if (!isArm) {
    if (near) {
      // Extra cross sections concentrate around the compressed shaft,
      // between the calf and the short retaining strap at the ankle.
      rows.splice(14, 0,
        [0, -.392, 0, .055, .064],
        [0, -.405, 0, .055, .065])
      rows.splice(11, 0,
        [0, -.34, -.002, .056, .06],
        [0, -.348, -.001, .054, .061])
      rows.splice(9, 0, [0, -.31, -.007, .057, .064])
      rows.splice(8, 0,
        [0, -.282, -.011, .059, .064],
        [0, -.291, -.01, .057, .063])
    }
    for (const row of rows) {
      const calf = clamp((row[1] + .32) / .19, 0, 1)
      row[3] *= 1 + calf * (hunter ? .105 : runner ? -.092 : scout ? -.054 : 0)
      row[4] *= 1 + calf * (hunter ? .064 : runner ? -.062 : scout ? -.045 : 0)
      if (hunter && row[1] > -.1) row[1] += .018
      if (scout && row[1] > -.1) row[1] -= .014
    }
  }
  const shaft = hunter ? 0x34272a : scout ? 0x765035 : runner ? 0x29232b : boot
  hidework.loft(rows, { sides, tone: isArm ? hide : shaft, axis: down, gather: isArm ? .013 : scout ? .055 : .036 })
  if (!isArm) {
    const p = hidework.positions, colors = hidework.colors
    const bell = (x: number) => Math.exp(-x * x)
    for (let i = 0, j = 0; i < p.length; i += 3, j += 4) {
      const x = p[i], y = p[i + 1], z = p[i + 2]
      const delta = y + .326 + .25 * side * x + .09 * z
      const crest = bell(delta / .012) + .75 * bell((delta - .038) / .015)
      const sunken = bell((delta + .014) / .012) + .73 * bell((delta - .021) / .011)
      const wrinkle = .126 * crest - .083 * sunken
      p[i] += wrinkle * x
      p[i + 2] += wrinkle * z
      const shade = 1 + .08 * crest - .27 * sunken
      for (let channel = 0; channel < 3; channel++) colors[j + channel] *= shade
    }
  }
  if (isArm) {
    hidework.belt(-0.087, 0.079, 0.078, 0.031, dark, sides)
    hidework.belt(-0.271, 0.05, 0.047, 0.034, dark, sides)
    metal.belt(-0.073, 0.081, 0.079, 0.009, gilt, sides)
    metal.belt(-0.282, 0.051, 0.048, 0.008, gilt, sides)
    if (near) {
      // Embossed brass lozenges on both sides of the leather arm guard.
      for (const j of [-1, 1]) {
        const mark = (angle: number, y: number) => {
          let k = 1
          while (k < rows.length - 1 && y < rows[k][1]) k++
          const a = rows[k - 1], b = rows[k]
          const t = clamp((y - a[1]) / (b[1] - a[1]), 0, 1)
          const width = a[3] + (b[3] - a[3]) * t + .0013
          const depth = a[4] + (b[4] - a[4]) * t + .0013
          return [j * Math.cos(angle) * width, y, Math.sin(angle) * depth]
        }
        // Inlaid returns follow the taper of the outside forearm.
        // A finer inset thread catches glancing light beside the ridge.
        if (j === side) {
          for (const sign of [-1, 1]) {
            const path = Array.from({ length: 11 }, (_, i) => {
              const t = i / 10
              const curve = .78 - .27 * Math.sin(t * Math.PI) - .105 * Math.sin(t * 3 * Math.PI)
              return mark(sign * curve, -.112 - .124 * t)
            })
            metal.cord(path, .0019, brass, front)
            const curl = Array.from({ length: 12 }, (_, i) => {
              const a = i * .42
              const c = .94 - .047 * i
              return mark(sign * (.68 + c * .251 * Math.cos(a)), -.172 - c * .024 * Math.sin(a))
            })
            metal.cord(curl, .0015, gilt, front)
          }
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
      // Waxed cord closes the inside seam to keep the bowstring side
      // smooth. Seat the crossings on the taper instead of a flat plane.
      const lace = (i: number, edge: number, top: number) => {
        const y = -.115 - .024 * i, x = .017 * edge
        const radius = .0895 + y * .163
        return [x, y, -Math.sqrt(radius * radius - x * x) - top]
      }
      for (const j of [-1, 1]) {
        const path = [lace(0, j, .001)]
        for (let i = 0; i < 5; i++) {
          const across = i % 2 ? -j : j
          path.push(lace(i + .5, 0, across === side ? .004 : .002), lace(i + 1, -across, .001))
        }
        hidework.cord(path, .0018, 0xa18059, V.Right())
      }
    }
  } else {
    // Equal topology across cuts. Hunters have a broad reinforced cuff;
    // scouts tie crossed linen wraps, rangers wear two narrower straps.
    const cuff = hunter ? -.056 : scout ? -.091 : runner ? -.105 : -.074
    const rim = hunter ? .107 : scout ? .091 : runner ? .087 : .096
    const strap = hunter ? 0x865332 : scout ? 0xb38a5c : runner ? 0x533c37 : 0x573027
    const cross = side * (scout ? .61 : hunter ? .07 : runner ? .46 : .22)
    const bands = [
      [scout ? -.18 : -.152, hunter ? .096 : scout ? .084 : .087, hunter ? .105 : .098, .19, cross],
      [scout ? -.234 : -.269, .068, .081, -.2, -cross],
      [-.374, .063, .07, 0, 0],
    ]
    const tilt = hunter ? .086 : runner ? -.17 : -.12
    hidework.belt(cuff, rim, rim + .002, hunter ? .055 : runner ? .028 : .04,
      hunter ? 0x694432 : runner ? 0x423436 : hide, sides, tilt, .1 * side)
    metal.belt(cuff + (hunter ? .021 : .012), rim + .001, rim + .003,
      hunter ? .011 : .006, scout ? 0x9a7248 : runner ? 0x755146 : brass, sides, tilt, .1 * side)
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
  // Fit the hide and its fittings together. The cuff tapers above
  // the wrist, leaving a narrower return where it meets the palm.
  for (const piece of [hidework, metal]) {
    const p = piece.positions
    for (let k = 0; k < p.length; k += 3) {
      const t = clamp(-p[k + 1] / (isArm ? .34 : .429), 0, 1)
      const fit = isArm ? .869 + .052 * t : .833 + .067 * t
      p[k] *= fit
      p[k + 2] *= fit
    }
  }
  if (!isArm) weather(hidework, cut, false)
  else {
    // Abrasion follows the exposed outside face and both tightened
    // cuffs. Dark recessed leather alternates with lightly rubbed high spots.
    for (const piece of [hidework, metal]) {
      const p = piece.positions, c = piece.colors
      for (let k = 0, j = 0; k < p.length; k += 3, j += 4) {
        const x = p[k] * side, y = p[k + 1], z = p[k + 2]
        const rub = clamp(11 * x + .33, 0, 1)
        const ripple = .58 * Math.sin(62 * y + 74 * z) + .42 * Math.sin(129 * x - 47 * y)
        const cuff = Math.exp(-(((Math.abs(y + .179) - .101) / .011) ** 2))
        const stain = .83 + (.096 + .137 * rub) * ripple + .08 * cuff
        c[j] *= stain + .11 * rub
        c[j + 1] *= stain + .071 * rub
        c[j + 2] *= stain + .018 * rub
      }
    }
  }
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
  const hunter = cut === 'hunter', scout = cut === 'scout', runner = cut === 'assassin'
  const upper = hunter ? 0x49302a : scout ? 0x6d442c : runner ? 0x35262a : boot
  for (const row of sections) {
    const z = row[2]
    const ball = clamp((z - .055) / .07, 0, 1)
    const toe = clamp((z - .145) / .055, 0, 1)
    row[3] *= 1 + (hunter ? .12 * ball + .45 * toe : scout || runner ? -.1 * ball - .14 * toe : 0)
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
    if (z >= .129) row[5] = hunter ? 0x755039 : scout ? 0x855737 : runner ? 0x433237 : 0x54382c
  }
  const vamp = sections.slice()
  if (near) {
    // Transverse flex creases start behind the toe box. The sole and
    // heel retain their flat contact surface underneath the leather.
    for (let i = 8; i >= 5; i--) {
      const a = sections[i], b = sections[i + 1]
      vamp.splice(i + 1, 0, [
        .5 * (a[0] + b[0]), .5 * (a[1] + b[1]) - .002, .5 * (a[2] + b[2]),
        .5 * (a[3] + b[3]) - .002, .5 * (a[4] + b[4]) - .002, i < 8 ? dark : upper,
      ])
    }
  }
  leather.loft(vamp, { sides, tone: upper, axis: front, square: hunter ? .68 : scout ? .95 : .82, gather: .025 })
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
  const p = leather.positions
  for (let k = 0; k < p.length; k += 3) {
    const ball = clamp((p[k + 2] - .031) / .093, 0, 1)
    p[k] *= .826
    // The heel and the ball of the foot keep their true contact plane.
    p[k + 1] -= Math.max(0, p[k + 1] + .052) * .236 * ball
  }
  weather(leather, cut, true)
  return leather.finish('shoe')
}

function glove(side: number, near: boolean, blade = false) {
  const leather = new Pattern()
  const draw = side === 1 && !blade
  // Leave a 44 mm bore for the leather-wrapped handle. On the other
  // hand the index and middle fingertips hook the string either side of the nock.
  const x = side * (draw ? .032 : blade ? .038 : .043)
  // Continuous padded heel inside the turned opening of the bracer.
  // Its long axis follows the palm across both weapon grips.
  const heel = side * (draw ? .036 : .041)
  const cuff = blade ? .012 : 0
  leather.loft([
    [heel, -.008, cuff - .061, .026, .019, dark],
    [heel, -.008, cuff - .054, .033, .024, dark],
    [heel, -.009, cuff - .044, .034, .025, hide],
    [heel, -.009, cuff - .031, .039, .024, boot],
    [heel, -.006, cuff - .016, .042, .021, hide],
  ], { sides: near ? 10 : 6, tone: hide, x: V.Up(), axis: front, square: .87, gather: .016 })
  leather.loft(
    [
      [x, 0.052, 0, 0.01, 0.013],
      [x, 0.043, 0, 0.018, 0.025],
      [x + side * .002, 0.032, -0.006, 0.022, 0.037],
      [x + side * .001, 0.016, -0.01, 0.024, 0.042],
      [x, 0, -0.012, 0.023, 0.043],
      [x - side * .002, -0.018, -0.014, 0.022, 0.043],
      [x - side * .003, -0.035, -0.008, 0.02, 0.032],
      [x, -0.046, -0.004, 0.016, 0.025],
      [x, -0.054, -0.003, 0.013, 0.021],
      [x, -0.06, -0.003, 0.004, 0.011, dark],
    ],
    { sides: near ? 14 : 8, tone: blade ? 0x33292b : boot, axis: down, square: 0.8, gather: 0.032 },
  )
  for (let i = 0; i < 4; i++) {
    // Knuckles project past the palm. Each sleeve of the glove narrows
    // at both flexion creases, then widens over the padded fingertip.
    const y = (draw ? [.0225, -.022, -.043, -.061] : [.031, .008, -.014, -.035])[i]
    const r = (blade ? [.0099, .0106, .0098, .0088] : [.0111, .0116, .0107, .0096])[i]
    const end = (draw ? 0.014 : blade ? .025 : 0.035) * [1, 1.02, .96, .82][i]
    const pad = blade ? 0x52403b : 0x714e38
    const finger: Section[] = [
      [side * 0.052, y, 0.006, r * 0.76, 0.009, dark],
      [side * 0.05, y + .001, .015, r, .012],
      [side * .045, y + .002, .025, r * 1.06, .013, pad],
      [side * .039, y + .003, .03, r, .011],
      [side * .032, y + .003, .034, r * .9, .0097, boot],
      [side * .027, y + .003, .036, r * .95, .011],
      [side * .021, y + .003, .037, r * 1.02, .0125, pad],
      [side * .015, y + .003, .037, r * .97, .011],
      [side * .006, y + .002, .036, r * .9, .0095, boot],
      [-side * end * .21, y + .001, .035, r * .93, .0105],
      [-side * end * .61, y, .029, r * 1.01, .011, pad],
      [-side * end * .85, y - .001, .022, r * .86, .009, boot],
      [-side * end * .97, y - .002, .015, r * .93, .0102],
      [-side * end, y - .003, .004, r * .9, .0108],
      [-side * end * .94, y - .004, -.005, r * .81, .009],
      [-side * end * .87, y - .005, -.01, r * .59, .006],
      [-side * end * .81, y - .006, -.012, r * .21, .002],
    ]
    if (draw) {
      // A Mediterranean hook grips a 3 mm string, not the 44 mm bow.
      // Index above the nock, two fingers below, little finger folded back.
      // The middle joint carries the string as its angle changes.
      const seam = [
        [.044, -.009], [.043, .001], [.041, .008], [.037, .014],
        [.031, .018], [.025, .021], [.019, .022], [.013, .021],
        [.007, .0185], [.001, .0155], [-.005, .0125], [-.009, .009],
        [-.0118, .004], [-.0125, -.002], [-.0115, -.009], [-.009, -.014], [-.007, -.017],
      ]
      for (const [k, row] of finger.entries()) {
        const t = k / (finger.length - 1)
        const [u, v] = seam[k]
        row[0] = u + (i === 3 ? .036 * t : -.00065 * i * t)
        row[1] = y + ((i === 0 ? -.012 : .005) + i * .002) * (1 - t) + .001 * Math.sin(t * Math.PI)
        row[2] = v * (i === 3 ? .72 : 1)
        row[4] *= .91
      }
    } else {
      for (const [k, row] of finger.entries()) {
        const t = k / (finger.length - 1)
        row[1] += (1.5 - i) * .0026 * Math.sin(t * Math.PI) - .003 * t * (i === 3 ? 1 : 0)
        row[1] -= .009 * Math.sin(t * 2.41)
        row[2] += .0027 * Math.sin(2.18 * t + i * .8)
        row[2] *= (blade ? .76 : 1) * [1, 1.045, 1, .89][i]
        if (!blade) {
          // The index wraps further around the grip than the little
          // finger. The finger roots stay together under the back panel.
          const angle = (.164 - .127 * i) * t
          const a = row[0], b = row[2]
          row[0] = a * Math.cos(angle) + b * Math.sin(angle)
          row[2] = b * Math.cos(angle) - a * Math.sin(angle)
          row[1] += (.002 - .006 * t) * (1.52 - i) + .004 * Math.cos(3.2 * t + .55 * i)
          row[3] *= 1.08 - .106 * t
        }
      }
    }
    leather.loft(near ? finger : finger.filter((_, j) => j % 2 === 0), {
      sides: near ? 10 : 6,
      tone: blade ? 0x473435 : hide,
      x: V.Up(),
      square: .75,
      gather: .037,
      digit: blade ? undefined : i,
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
  const thumb: Section[] = draw
    ? [
        [x + .004, -.012, -.031, .016, .013],
        [.036, .004, -.039, .021, .017, boot],
        [.032, .018, -.039, .018, .017],
        [.026, .027, -.034, .014, .014, boot],
        [.022, .032, -.028, .014, .013],
        [.018, .034, -.019, .013, .013, boot],
        [.015, .033, -.012, .012, .011],
        [.015, .03, -.006, .01, .01],
        [.017, .027, -.002, .004, .004],
      ]
    : [
      [x, -0.012, -0.031, 0.013, 0.012],
      [x, 0.004, -0.038, 0.02, 0.018],
      [side * 0.028, 0.019, -0.039, 0.018, 0.017],
      [side * 0.015, 0.027, -0.039, 0.014, 0.014, boot],
      [side * 0.009, 0.032, -0.039, 0.016, 0.015, blade ? boot : hide],
      [0, 0.039, -0.037, 0.014, 0.013],
      [-side * 0.012, 0.042, -0.033, 0.013, 0.013],
      [-side * 0.022, 0.042, -0.027, 0.012, 0.012],
      [-side * 0.026, 0.041, -0.021, 0.005, 0.007],
    ]
  leather.loft(thumb, { sides: near ? 12 : 8, tone: blade ? 0x473435 : hide, x: V.Up(), square: .85,
    digit: draw ? 4 : undefined })
  // The leather is compressed at the shaft. Leave the inner bore
  // alone while shaping the knuckles and the outer palm.
  const p = leather.positions
  for (let k = 0; k < p.length; k += 3) {
    p[k] -= Math.sign(p[k]) * Math.max(0, Math.abs(p[k]) - .028) * .18
    p[k + 1] *= .91
    p[k + 2] -= Math.sign(p[k + 2]) * Math.max(0, Math.abs(p[k + 2]) - .026) * .115
    if (!draw && !blade) {
      const d = Math.hypot(p[k], p[k + 2])
      if (d < .022 && d > .001) {
        p[k] *= .022 / d
        p[k + 2] *= .022 / d
      }
    }
  }
  return leather.finish('hand')
}

/** The turned edges, groove and worn centre share the existing leather
 * stream. A hard cylinder would show a flat end cap across the torso. */
function waistBand(near: boolean, runner: boolean) {
  const band = new Pattern()
  const face = runner ? 0x36262b : 0x45332b
  const cord = runner ? 0x63463b : 0x916642
  const cuts: Section[] = [
    [0, .055, 0, .155, .111, dark],
    [0, .056, 0, .18, .13, boot],
    [0, .053, 0, .187, .139, hide],
    [0, .047, 0, .19, .141, cord],
    [0, .042, 0, .188, .139, dark],
    [0, .034, 0, .185, .137],
    [0, -.034, 0, .186, .138],
    [0, -.041, 0, .187, .139, dark],
    [0, -.047, 0, .19, .141, cord],
    [0, -.052, 0, .188, .14, hide],
    [0, -.055, 0, .181, .132, boot],
    [0, -.054, 0, .162, .122, dark],
  ]
  band.loft(near ? cuts : cuts.filter((_, i) => [0, 2, 3, 5, 6, 8, 9, 11].includes(i)),
    { sides: near ? 26 : 14, tone: face, axis: down, gather: .007 })
  return band.finish('rigid')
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
      assassin: legs('assassin'),
      arm: sleeve(true, near, side),
      guardedArm: sleeve(true, near, side, true, 'hunter'),
      scoutArm: sleeve(true, near, side, false, 'scout'),
      knifeArm: sleeve(true, near, side, false, 'assassin'),
      glove: glove(side, near),
      knifeGlove: glove(side, near, true),
      vambrace: guards(true, side, near),
    }
  })
}

type Wardrobe = ReturnType<typeof wardrobe>
// Only CPU patterns are shared. Stream.append consumes the scratch skin
// matrices synchronously, and each match owns its own GPU buffers.
let nearbyPatterns: Wardrobe | undefined
let distantPatterns: Wardrobe | undefined
let cinches: Pattern[] | undefined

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

type Piece = Pattern | Sling | Baldric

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
    belt: Pattern,
    strap: Baldric,
  ) {
    const list: Piece[] = pieces(high, finish)
    if (finish === 'leather') list.push(sling, belt, strap)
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

  attach(piece: Sling | Baldric, actorId: number) {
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
        const hang = folds[i + 2]
        const factor = 1 + folds[i] * compression
        x = x * factor - m[k + 1] * hang
        z = z * factor - m[k + 7] * hang
        b -= folds[i + 1] * compression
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
  private readonly belts = (cinches ??= [waistBand(true, false), waistBand(true, true),
    waistBand(false, false), waistBand(false, true)])
  private readonly nearby: boolean[] = []
  private readonly pose = new Palette()
  private readonly sling = new Sling()
  private readonly strap = new Baldric()

  constructor(
    scene: Scene,
    light: Lighting,
    glow: GlowLayer,
    private game: GameSimulation,
  ) {
    const stream = (finish: Finish) =>
      new Stream(scene, light, glow, finish, this.high, game.actors.length, this.sling, this.belts[0], this.strap)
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

  baldric(actor: Actor, shirt: Doublet, pose: Spine) {
    shirt.fitStrap(this.strap, actor.id, pose, actor.role === 'assassin')
    this.leather.attach(this.strap, actor.id)
    return this.strap
  }

  waist(actor: Actor, center: V, turn: number, scale: number) {
    this.pose.waist(center, actor.yaw + turn, scale)
    const index = (this.nearby[actor.id] ? 0 : 2) + Number(actor.role === 'assassin')
    this.leather.append(this.belts[index], this.pose, actor.id)
  }

  harness(actor: Actor, path: V[], axis: V, shoulder: V, scale: number) {
    this.sling.fit(path, axis, shoulder, scale)
    this.leather.attach(this.sling, actor.id)
    return this.sling.hardware(scale)
  }

  leg(actor: Actor, side: number, hip: V, knee: V, ankle: V, toe: Quaternion, scale: number): void {
    const gear = this.outfit(actor, side)[actor.role === 'assassin' ? 'assassin' : legCuts[actor.id]]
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

  arm(actor: Actor, side: number, shoulder: V, elbow: V, hand: V, axis: V, scale: number,
    lowerGuard = false, forward?: V, wristGoal?: V, easeGrip = 0): void {
    const gear = this.outfit(actor, side)
    const right = new V(Math.cos(actor.yaw), 0, -Math.sin(actor.yaw))
    // The knife can point straight ahead. Roll its knuckles down so the
    // wrist frame remains well defined as the blade crosses that axis.
    const fwd = forward ?? new V(-right.z, actor.role === 'assassin' ? -0.8 : 0, right.x)
    const x = V.Cross(axis, fwd).normalize()
    const z = V.Cross(x, axis).normalize()
    const wrist = wristGoal ?? hand.add(x.scale(side * 0.041 * scale)).subtractInPlace(z.scale(0.025 * scale))
    this.pose.bend(shoulder, elbow, wrist, right, scale, 0.328, 0.342, z.negate())
    const sleeve = actor.role === 'assassin' ? gear.knifeArm : lowerGuard ? gear.guardedArm
      : patterns[actor.id].scout ? gear.scoutArm : gear.arm
    this.cloth.append(sleeve, this.pose, actor.id)
    this.leather.append(gear.vambrace.leather, this.pose, actor.id)
    this.brass.append(gear.vambrace.brass, this.pose, actor.id)
    const elapsed = COOLDOWN - actor.cooldown
    const release =
      actor.role !== 'archer' || side < 0 || !actor.cooldown
        ? 0
        : clamp((elapsed + 0.011) / 0.045, 0, 1) * clamp((COOLDOWN - elapsed) / 0.15, 0, 1)
    const pull = side > 0 && actor.role === 'archer' ? actor.charge / MAX_CHARGE : 0
    this.pose.hand(hand, x, axis, z, scale, release, pull, easeGrip)
    this.leather.append(actor.role === 'assassin' ? gear.knifeGlove : gear.glove, this.pose, actor.id)
  }

  flush(): void {
    this.cloth.flush()
    this.leather.flush()
    this.brass.flush()
  }
}
