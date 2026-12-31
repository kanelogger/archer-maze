import type { Scene } from '@babylonjs/core/scene'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { clamp } from '../core/math'
import type { Role } from '../core/types'
import { actorSlot } from './Batch'
import { garmentIndices, garmentNormals, GarmentSlices } from './GarmentNormals'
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
  { head: 'hood', dye: 0xadbac7, chest: .992, mantle: -.031, bias: -.083 },
  { head: 'crest', dye: 0xc697c7, chest: 1.135, mantle: 0.044, bias: 0.029 },
  { head: 'helm', dye: 0x84c2d0, chest: 1.115, mantle: 0.032, bias: -0.022 },
  { head: 'mantle', dye: 0x90bd8c, chest: 1.035, mantle: -0.056, bias: -0.087 },
  { head: 'brim', dye: 0xeeb46c, chest: 0.975, mantle: -0.034, bias: 0.061 },
  { head: 'plume', dye: 0xd788ae, chest: 1.012, mantle: 0.009, bias: 0.078 },
  { head: 'headwrap', dye: 0xd58863, chest: 0.907, mantle: -0.066, bias: 0.027 },
  { head: 'felt', dye: 0xc3cc79, chest: 0.88, mantle: -0.073, bias: -0.059 },
] as const

// Angular opening below the neck wrap, diagonal wrap of the lapel,
// depth of the front point, and binding dyed to match the headgear.
const tailoring = {
  hood:     { opening: 1.12, lapel: .19, point: .068, braid: 0xc8a76e },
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
  const shoulder = 0.207 + (cut.chest - 1) * 0.114
  const skirt = hunter ? 0.79 : scout ? 1.16 : 1
  return { ...cut, ...tailoring[cut.head], hunter, scout, shoulder, skirt }
})

export class Doublet {
  private readonly active = new Uint8Array(8)
  readonly mesh: Mesh
  private readonly xyz = new Float32Array(8 * stride * 3)
  private readonly normals = new Float32Array(this.xyz.length)
  private readonly pattern = new Float32Array(this.xyz.length)
  // Precomputed diagonal ridges for axial twist, side compression and
  // buckling at the waist. The live pose only weights these three fields.
  private readonly folds = new Float32Array(this.xyz.length)
  private readonly subsets: GarmentSlices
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
            const fold = (ridge - 0.74 * furrow) * irregular * (outer ? 0.099 : 0.061)
            const tip = point * Math.max(0, 1 - 7 * Math.min(u, 1-u))
            const off = outer
              ? (mantle + bias * sn - .039 * (1 - cs) - tip) * (1 - v) ** 2 -
                .012 * Math.sin(theta * 4 + id)
              : .006 * Math.sin(5 * theta + 6 * h)
            const flare = outer && head === 'mantle' ? 1 + 0.25 * (1 - v) : 1
            // Turn the upper front of the mantle in under the scarf. Fade
            // out below the neckline and before reaching the shoulder seam.
            const tuck = outer ? clamp((h - 0.466) / 0.049, 0, 1) * clamp(cs * 2.4, 0, 1) : 0
            // Cut back the front of the mantle at the armhole. Leave
            // the rear panel long, but keep the bias tape under the
            // shoulder plate as the sleeve reaches across the chest.
            const armhole = outer ? clamp((Math.abs(sn) - .68) * 4, 0, 1) *
              clamp((cs + .36) * 3.8, 0, 1) * clamp((h - .27) / .131, 0, 1) : 0
            // The leading edge of the short mantle turns under the
            // placket and baldric. A free lip here crosses the strap as
            // the near shoulder rises and the cloth breathes.
            const facingTuck = outer && !id ? clamp((h - .228) / .102, 0, 1) *
              clamp((cs + .16) * 2.48, 0, 1) : 0
            this.pattern[3 * index] = rx * sn * cut * flare * (1 + fold) * (1 - 0.18 * tuck - .16 * armhole - .19 * facingTuck)
            this.pattern[3 * index + 1] = off - 0.013 * tuck
            // The back is cut long behind the quiver. Roll the lapels
            // forward over the chest rather than burying them in the shirt.
            const roll = outer ? .081 * clamp(cs * 1.7, 0, 1) * clamp((.5 - h) / .15, 0, 1) : 0
            this.pattern[3 * index + 2] = rz * cs * (1 + fold) * (1 - .135 * tuck) + dz + roll - .047 * armhole - .084 * facingTuck
            // Keep cuffs, belt and shoulder sockets fixed. Leave room
            // for the player's crossed sheaths under the back panel.
            const free = clamp((h - .105) / .08, 0, 1) * clamp((.49 - h) / .11, 0, 1) *
              clamp((h + off - .085) / .044, 0, 1) *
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
              (trim ? 2.24 : binding ? .53 : facing ? 1.42 : placket ? 1.23 : outer && id > 0 ? 1.33 : 1)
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
    this.subsets = new GarmentSlices(this.indices, this.active.length)
    data.indices = this.subsets.draw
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
    this.active.fill(0)
  }
  fitStrap(band: Baldric, id: number, pose: Spine, knife: boolean) {
    band.fit(id, pose, this.xyz, knife)
  }

  // The clasps are sewn on top of the moving placket. Read their sockets
  // from the submitted panel so a draw or flinch cannot pull them off it.
  fastening(id: number, row: number, column: -1 | 0 | 1, pose: Spine, clearance: number) {
    const i = 3 * (id * stride + (12 + 2 * row) * (samples + 1) + (column < 0 ? samples - 1 : column))
    const outward = pose.section(body[12 + 2 * row][0])
    return new Vector3(this.xyz[i] + outward.sn * clearance * pose.scale, this.xyz[i + 1],
      this.xyz[i + 2] + outward.cs * clearance * pose.scale)
  }

  skin(id: number, pose: Spine, breath: number, tension: number, impact: number, role: Role = 'archer') {
    const s = pose.scale
    this.active[id] = 1
    const runner = role === 'assassin'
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
        const fitted = runner && panel === cape ? clamp((.49 - height) / .17, 0, 1) : 0
        const belt = clamp((.15 - height) / .032, 0, 1)
        for (let col = 0; col <= samples; col++) {
          const wrinkle = twist * this.folds[k] + lean * this.folds[k+1] + compression * this.folds[k+2]
          const x = this.pattern[k] * (1 + wrinkle) * (1 - .048 * belt - .081 * fitted),
            dy = this.pattern[k + 1] + .031 * wrinkle + .072 * fitted,
            back = this.pattern[k + 2] * (1 + wrinkle) * (1 - .115 * belt - .063 * fitted)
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
    garmentNormals(this.xyz, this.indices, this.normals, this.active)
    this.subsets.sync(this.mesh, this.active)
    this.mesh.updateVerticesData('position', this.xyz)
    this.mesh.updateVerticesData('normal', this.normals)
  }
}

const crossSection = [
  [-1, .001, 0x2f201c], [-.95, .004, 0x825539], [-.84, .005, 0x523321],
  [-.72, .005, 0xb78e64], [-.64, .005, 0x442c23], [0, .008, 0x5b3a28],
  [.76, .005, 0x51321e], [.91, .005, 0x8c6041], [1, .001, 0x241c1a],
]
const strapFirst = 4, strapRows = 19
const strapWidth = crossSection.length

/** A diagonal shoulder strap made from a cut of the same leather as the
 * quiver. Its rings sample the deformed shirt after breathing, axial twist
 * and compression, rather than linearly interpolating between two bones. */
export class Baldric {
  readonly positions = new Float32Array(strapRows * strapWidth * 3)
  readonly normals = new Float32Array(this.positions.length)
  readonly colors: number[] = []
  readonly uv: number[] = []
  readonly indices: Uint16Array
  // Source column, blend within the panel and outward-facing direction.
  private readonly mapping = new Float32Array(strapRows * strapWidth * 4)

  constructor() {
    const triangles: number[] = []
    for (let row = 0; row < strapRows; row++) {
      const h = body[strapFirst + row][0]
      const v = clamp((h - .076) / .42, 0, 1)
      // Turn the top of the baldric towards the collar. It passes under
      // the scarf inside the plate instead of crossing the turned lip.
      const roll = clamp((v - .55) / .34, 0, 1)
      const bend = roll * roll * (3 - 2 * roll)
      const centre = 2.04 * (v - .5) + .061 * Math.sin(v * Math.PI) - .234 * bend
      for (let col = 0; col < strapWidth; col++) {
        const [offset, , tint] = crossSection[col]
        const a = centre + offset * (.219 - .046 * bend)
        const sample = (1 + a / (2 * Math.PI)) % 1 * samples
        const index = row * strapWidth + col
        const k = index * 4
        this.mapping[k] = Math.floor(sample)
        this.mapping[k + 1] = sample - Math.floor(sample)
        this.mapping[k + 2] = Math.sin(a)
        this.mapping[k + 3] = Math.cos(a)
        const polish = col === 3 && row % 2 ? .52 : .86 + .09 * Math.cos(19 * v + col)
        this.colors.push((tint >> 16) / 255 * polish, ((tint >> 8) & 255) / 255 * polish,
          (tint & 255) / 255 * polish, 1)
        this.uv.push(.5 + .12 * offset, 1.42 * v)
        if (col && row) {
          const j = index - strapWidth
          triangles.push(j - 1, index - 1, index, j - 1, index, j)
        }
      }
    }
    this.indices = garmentIndices(this.positions.length / 3, triangles)
  }

  fit(id: number, pose: Spine, shirt: Float32Array, knife: boolean) {
    let at = 0
    const map = this.mapping
    for (let row = 0; row < strapRows; row++) {
      const section = strapFirst + row
      const frame = pose.section(body[section][0])
      const ring = id * stride + section * (samples + 1)
      for (let col = 0; col < strapWidth; col++) {
        const k = (row * strapWidth + (knife ? strapWidth - 1 - col : col)) * 4
        const t = map[k + 1]
        // Mirror the fastening to leave the leading knife hand free.
        const a = 3 * (ring + (knife ? samples - map[k] : map[k]))
        const b = a + (knife ? -3 : 3)
        const x = map[k + 2] * (knife ? -1 : 1)
        const z = map[k + 3]
        const nx = frame.cs * x + frame.sn * z, nz = frame.cs * z - frame.sn * x
        const edge = col === 0 ? -.87 : col === strapWidth - 1 ? .87 : .12 * crossSection[col][0]
        const cant = (knife ? 1 : -1) * .66 * edge
        const inv = 1 / Math.sqrt(1 + edge * edge + cant * cant)
        this.normals[at] = (nx + edge * nz) * inv
        this.normals[at + 1] = cant * inv
        this.normals[at + 2] = (nz - edge * nx) * inv
        const lift = pose.scale * (crossSection[col][1] + .004)
        this.positions[at++] = (1-t) * shirt[a] + t * shirt[b] + lift * (frame.cs * x + frame.sn * z)
        this.positions[at++] = (1-t) * shirt[a+1] + t * shirt[b+1]
        this.positions[at++] = (1-t) * shirt[a+2] + t * shirt[b+2] + lift * (frame.cs * z - frame.sn * x)
      }
    }
  }

  socket(row: number, column: number) {
    return Vector3.FromArray(this.positions, 3 * (strapWidth * row + column))
  }
}
