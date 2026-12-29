import type { Scene } from '@babylonjs/core/scene'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { clamp } from '../core/math'
import { actorSlot } from './Batch'
import { garmentIndices, garmentNormals } from './GarmentNormals'
import type { Lighting } from './Lighting'

/** Pelvis and thorax share a spine. Preserve girth during axial twist by
 * rotating the ring frames, not averaging already rotated vertex positions. */
export class Spine {
  constructor(
    readonly hip: Vector3,
    readonly upper: Vector3,
    readonly scale: number,
    readonly pelvis: number,
    readonly thorax: number,
    readonly roll: number,
  ) {}

  section(y: number) {
    const k = clamp(y / 0.48, 0, 1)
    const w = k * k * (3 - 2 * k)
    const angle = this.pelvis + (this.thorax - this.pelvis) * w
    return {
      sn: Math.sin(angle),
      cs: Math.cos(angle),
      roll: w * this.roll,
      x: this.hip.x + (this.upper.x - this.hip.x) * k,
      z: this.hip.z + (this.upper.z - this.hip.z) * k,
      y: this.hip.y + y * this.scale + (this.upper.y - this.hip.y - 0.48 * this.scale) * k,
    }
  }
  at(x: number, y: number, z: number) {
    const r = this.section(y)
    return new Vector3(
      r.x + (r.cs * x + r.sn * z) * this.scale,
      r.y + r.roll * x * this.scale,
      r.z + (r.cs * z - r.sn * x) * this.scale,
    )
  }
}

// The close-fitting waist carries horizontal compression folds below the chest.
// A second, heavier panel covers the shoulders with a piped, turned-under edge.
type Ring = [number, number, number, number?]
const body: Ring[] = [
  [-0.042, 0.155, 0.121],
  [0, 0.173, 0.129],
  [0.028, 0.169, 0.121],
  [0.071, 0.153, 0.105],
  [0.101, 0.159, 0.111],
  [0.116, 0.174, 0.116],
  [0.127, 0.154, 0.106],
  [0.141, 0.166, 0.123],
  [0.166, 0.172, 0.127],
  [0.177, 0.161, 0.114],
  [0.2, 0.169, 0.121],
  [0.228, 0.17, 0.129],
  [0.263, 0.18, 0.134],
  [0.303, 0.182, 0.142],
  [0.344, 0.202, 0.144],
  [0.381, 0.212, 0.135],
  [0.41, 0.215, 0.131],
  [0.443, 0.224, 0.133],
  [0.46, 0.229, 0.137],
  [0.489, 0.213, 0.123],
  [0.507, 0.184, 0.121],
  [0.529, 0.153, 0.111],
  [0.556, 0.088, 0.082],
  [0.583, 0.073, 0.073],
]
const cape: Ring[] = [
  [0.214, 0.211, 0.16, -0.056],
  [0.212, 0.229, 0.169, -0.054],
  [0.219, 0.232, 0.173, -0.055],
  [0.222, 0.231, 0.172, -0.055],
  [0.226, 0.228, 0.171, -0.055],
  [0.24, 0.218, 0.167, -0.056],
  [0.281, 0.225, 0.165, -0.054],
  [0.32, 0.239, 0.163, -0.049],
  [0.371, 0.246, 0.169, -0.032],
  [0.417, 0.249, 0.164, -0.015],
  [0.439, 0.257, 0.169, -0.01],
  [0.45, 0.24, 0.158, -0.011],
  [0.48, 0.248, 0.156],
  [0.503, 0.23, 0.151],
  [0.516, 0.195, 0.158],
  [0.533, 0.177, 0.164],
  [0.546, 0.156, 0.134],
  [0.558, 0.112, 0.115],
]
const samples = 44
const sections = body.length + cape.length
const stride = (samples + 1) * sections
// A short mantle keeps the armoured shoulders clear. The softer travelling
// cloaks fall asymmetrically, with a longer edge over one arm.
const cuts = [
  { head: 'hood', dye: 0xe8e3dc, chest: 1, mantle: 0, bias: 0 },
  { head: 'crest', dye: 0xda90da, chest: 1.135, mantle: 0.044, bias: 0.029 },
  { head: 'helm', dye: 0x7ed2de, chest: 1.115, mantle: 0.032, bias: -0.022 },
  { head: 'mantle', dye: 0x85d08a, chest: 1.035, mantle: -0.056, bias: -0.087 },
  { head: 'brim', dye: 0xeeb46c, chest: 0.975, mantle: -0.034, bias: 0.061 },
  { head: 'plume', dye: 0xd788ae, chest: 1.012, mantle: 0.009, bias: 0.078 },
  { head: 'headwrap', dye: 0xd58863, chest: 0.907, mantle: -0.066, bias: 0.027 },
  { head: 'felt', dye: 0xc3cc79, chest: 0.88, mantle: -0.073, bias: -0.059 },
] as const

// Angular opening below the neck wrap, diagonal wrap of the lapel,
// depth of the front point, and binding dyed to match the headgear.
const tailoring = {
  hood:     { opening: .91, lapel: 0,    point: .026, braid: 0xdbac67 },
  crest:    { opening: .58, lapel: .18,  point: .072, braid: 0xe8ac79 },
  helm:     { opening: 1.3, lapel: 0,    point: 0,    braid: 0xa1cde1 },
  mantle:   { opening: .43, lapel: -.18, point: .074, braid: 0x9cce86 },
  brim:     { opening: .96, lapel: .34,  point: .053, braid: 0xf1be72 },
  plume:    { opening: .74, lapel: -.28, point: .032, braid: 0xe59aa7 },
  headwrap: { opening: 1.1, lapel: .12,  point: .097, braid: 0xf5b469 },
  felt:     { opening: .66, lapel: .25,  point: .01,  braid: 0xd0cd8b },
}

// One set of measurements for the doublet, armour and coat. Only the cut
// changes between archers, leaving world scale and combat capsules identical.
export const patterns = cuts.map((cut, id) => {
  const hunter = id === 1 || id === 2
  const scout = id >= 6
  const shoulder = 0.198 + (cut.chest - 1) * 0.114
  const skirt = hunter ? 0.79 : scout ? 1.16 : 1
  return { ...cut, ...tailoring[cut.head], hunter, scout, shoulder, skirt }
})

export class Doublet {
  readonly mesh: Mesh
  private readonly xyz = new Float32Array(8 * stride * 3)
  private readonly normals = new Float32Array(this.xyz.length)
  private readonly pattern = new Float32Array(this.xyz.length)
  // Precomputed diagonal ridges for axial twist, side compression and
  // buckling at the waist. The live pose only weights these three fields.
  private readonly folds = new Float32Array(this.xyz.length)
  private readonly indices: Uint16Array
  constructor(scene: Scene, light: Lighting, glow: GlowLayer) {
    const triangles: number[] = [],
      uv: number[] = [],
      dyes: number[] = []
    for (let id = 0; id < 8; id++) {
      const { chest, mantle, bias, dye, head, opening, lapel, point, braid } = patterns[id]
      for (const panel of [body, cape]) {
        const outer = panel === cape
        for (let j = 0; j < panel.length; j++) {
          const [h, rx, rz, dz = 0] = panel[j]
          const v = outer
            ? (j <= 2 ? j : j <= 4 ? 2 + (j - 2) * 0.24 : j - 2) / (cape.length - 3)
            : j / (panel.length - 1)
          const cut = 1 + (chest - 1) * (outer ? 1 : clamp((h - 0.09) / 0.25, 0, 1))
          // Turn both sides in under the existing wrap. Vary only the
          // exposed opening so the upper seam stays seated during a draw.
          const bib = outer ? clamp((.514 - h) / .145, 0, 1) : 0
          const front = outer ? .56 + (opening - .56) * bib + .22 * (1 - v) ** 2 : 0
          for (let i = 0; i <= samples; i++) {
            const index = uv.length / 2
            const u = i / samples,
              theta = front + u * (Math.PI * 2 - front * 2) + lapel * bib
            const sn = Math.sin(theta), cs = Math.cos(theta)
            const irregular = 1 + 0.14 * Math.sin(theta * 3 + id * 1.3)
            const ridge = Math.sin(theta * 13 + 4 * h + id * 0.47) * 0.34 + Math.sin(theta * 8 - 6 * h) * 0.48
            const furrow = Math.pow(Math.max(0, Math.cos(theta * 16 - 2 * Math.sin(5 * h))), 4)
            const fold = (ridge - 0.74 * furrow) * irregular * (outer ? 0.104 : 0.043)
            const tip = point * Math.max(0, 1 - 7 * Math.min(u, 1-u))
            const off = outer
              ? (mantle + bias * sn - .039 * (1 - cs) - tip) * (1 - v) ** 2 -
                .012 * Math.sin(theta * 4 + id)
              : .006 * Math.sin(5 * theta + 6 * h)
            const flare = outer && head === 'mantle' ? 1 + 0.25 * (1 - v) : 1
            // Turn the upper front of the mantle in under the scarf. Fade
            // out below the neckline and before reaching the shoulder seam.
            const tuck = outer ? clamp((h - 0.466) / 0.049, 0, 1) * clamp(cs * 2.4, 0, 1) : 0
            this.pattern[3 * index] = rx * sn * cut * flare * (1 + fold) * (1 - 0.18 * tuck)
            this.pattern[3 * index + 1] = off - 0.013 * tuck
            // The back is cut long behind the quiver. Roll the lapels
            // forward over the chest rather than burying them in the shirt.
            const roll = outer ? .081 * clamp(cs * 1.7, 0, 1) * clamp((.5 - h) / .15, 0, 1) : 0
            this.pattern[3 * index + 2] = rz * cs * (1 + fold) * (1 - .135 * tuck) + dz + roll
            // Keep cuffs, belt and shoulder sockets fixed. Leave room
            // for the player's crossed sheaths under the back panel.
            const free = clamp((h - .105) / .08, 0, 1) * clamp((.49 - h) / .11, 0, 1) *
              (outer && !id ? clamp(.72 + cs, 0, 1) : 1)
            const diagonal = 48*h + 4.4*sn + .72*cs
            this.folds[3*index] = .059 * free * Math.sin(diagonal)
            this.folds[3*index+1] = .046 * free * sn * Math.sin(diagonal - 8*sn)
            this.folds[3*index+2] = .065 * free * Math.cos(53*h - 1.7*sn + cs)
            const trim = outer && (j === 3 || i === 1 || i === samples - 1)
            const binding = outer && (j === 2 || i < 3 || i > samples - 3)
            const facing = outer && id > 0 && (j === 4 || j === 5 || i === 3 || i === samples - 3)
            const placket = !outer && h > .11 && h < .49 && (i === 1 || i === samples - 1)
            const m =
              clamp((outer ? 1.03 : .92) + fold * 1.75, .38, 1.19) *
              (trim ? 1.76 : binding ? .68 : facing ? 1.49 : placket ? 1.31 : outer && id > 0 ? 1.33 : 1)
            const c = trim || facing || placket ? braid : dye
            dyes.push(
              ((c >> 16) * m) / 255,
              (((c >> 8) & 255) * m) / 255,
              ((c & 255) * m) / 255,
              actorSlot(id),
            )
            uv.push(0.98 * u + 0.02 * v, v)
            if (i && j) {
              const k = index - samples - 1
              triangles.push(k - 1, index - 1, index, k - 1, index, k)
            }
          }
        }
      }
    }
    this.indices = garmentIndices(this.xyz.length / 3, triangles)
    const data = new VertexData()
    data.positions = this.xyz
    data.normals = this.normals
    data.indices = this.indices
    data.uvs = uv
    data.colors = dyes
    this.mesh = new Mesh('tailored torso', scene)
    data.applyToMesh(this.mesh, true)
    this.mesh.material = light.surface('cloak')
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.doNotSyncBoundingInfo = true
    this.mesh.isPickable = false
    light.cast(this.mesh)
    glow.addIncludedOnlyMesh(this.mesh)
  }

  begin() {
    this.xyz.fill(0)
  }
  skin(id: number, pose: Spine, breath: number, tension: number, impact: number) {
    const s = pose.scale
    const twist = clamp((pose.thorax - pose.pelvis) * 1.52 + .24 * tension, -1, 1)
    const lean = clamp(-pose.roll * 4, -1, 1)
    const compression = clamp((.48 - (pose.upper.y - pose.hip.y) / s) * 6 + .62 * impact, 0, 1)
    let k = id * stride * 3
    for (const panel of [body, cape]) {
      for (const [height] of panel) {
        const frame = pose.section(height)
        const shoulder = clamp((height - 0.26) / 0.2, 0, 1)
        const gather = Math.sin(58 * height + 4 * tension) * 0.009 * shoulder
        const stress = (0.013 * tension + gather) * shoulder
        for (let col = 0; col <= samples; col++) {
          const wrinkle = twist * this.folds[k] + lean * this.folds[k+1] + compression * this.folds[k+2]
          const x = this.pattern[k] * (1 + wrinkle),
            dy = this.pattern[k + 1] + .031 * wrinkle,
            back = this.pattern[k + 2] * (1 + wrinkle)
          const pull = clamp(x * 5, -1, 1)
          const z = back * (1 + breath * shoulder) - stress * pull - 0.022 * impact * shoulder
          this.xyz[k++] = frame.x + (frame.cs * x + frame.sn * z) * s
          this.xyz[k++] = frame.y + (frame.roll * x + dy + stress * pull * pull) * s
          this.xyz[k++] = frame.z + (frame.cs * z - frame.sn * x) * s
        }
      }
    }
  }
  flush() {
    garmentNormals(this.xyz, this.indices, this.normals)
    this.mesh.updateVerticesData('position', this.xyz)
    this.mesh.updateVerticesData('normal', this.normals)
  }
}
