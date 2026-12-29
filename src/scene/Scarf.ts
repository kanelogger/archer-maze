import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { actorSlot } from './Batch'
import { garmentIndices, garmentNormals } from './GarmentNormals'
import type { Scene } from '@babylonjs/core/scene'
import { SPEEDS } from '../config/balance'
import { moveCircle } from '../core/collision'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp } from '../core/math'
import { weatherAt, windAt } from '../core/Weather'
import type { Actor, Vec3 } from '../core/types'
import type { Lighting } from './Lighting'

export const scarves = [0xa21b26, 0x795e90, 0x447c88, 0x5f7756, 0xab7846, 0x99596e, 0xad5b3f, 0x988d57]

// Each cross section closes around the fabric. The two closely spaced outer
// columns form a woven border, with no coplanar overlay to fight the cloth.
const across = [-1, -0.95, -0.895, -0.73, -0.56, -0.39, -0.2, 0, 0.19, 0.36, 0.53, 0.71, 0.895, 0.95, 1]
// Separate fixed transverse waves from the changing phase at each
// joint. Both sides of a fold share these rest-space coefficients.
const waves = across.map(v => ({
  x: v, pinchCos: Math.cos(v * 7.2), pinchSin: Math.sin(v * 7.2),
  foldCos: Math.cos(v * 11), foldSin: Math.sin(v * 11),
  rippleCos: Math.cos(v), rippleSin: Math.sin(v),
  taper: 1 - .62 * v * v, notch: 1 - Math.abs(v) + .23 * v,
  fray: .19 * Math.cos(29 * v + .33) + .15 * Math.sin(19 * v - .42),
}))
const ring = across.length * 2
const segments = 24
const count = (segments + 1) * ring
const tails = [
  { length: 0.94, width: 0.168 },
  { length: 0.73, width: 0.122 },
]
const vertexCount = count * tails.length

// Pair a broad outer wrap with a narrower return. Hunters tuck their
// ends above the armour. The light travelling cloth trails and twists.
const cuts = [
  [1.075, .84, .82, 1.12, .15],
  [.69, .62, 1.12, .84, -.15],
  [.76, .91, .85, .78, .24],
  [1.07, .72, 1.10, .88, .12],
  [.84, .64, .96, 1.05, -.12],
  [.97, 1.14, .77, .83, .34],
  [.78, .57, 1.03, 1.17, .16],
  [1.12, .83, .86, .93, -.08],
].map(([outer, inner, width, flutter, drape]) => ({
  flutter, drape,
  panels: tails.map((panel, index) => ({
    length: panel.length * (index ? inner : outer),
    width: panel.width * width,
  })),
}))

function topology() {
  const triangles: number[] = []
  for (let k = 0; k < tails.length; k++) {
    for (let i = 0; i < segments; i++) {
      const row = k * count + i * ring
      for (let j = 0; j < ring; j++) {
        const a = row + j,
          b = row + ((j + 1) % ring)
        triangles.push(a, b, a + ring, b, b + ring, a + ring)
      }
    }
    const end = k * count + segments * ring
    for (let j = 0; j < across.length - 1; j++) {
      const a = end + j,
        b = end + ring - j - 1
      triangles.push(a, a + 1, b, b, a + 1, b - 1)
    }
  }
  return garmentIndices(vertexCount, triangles)
}

const indices = topology()

function createRibbon(
  id: number,
  coordinates: Float32Array,
  shading: Float32Array,
  tints: Float32Array,
  texcoords: Float32Array,
) {
  const slot = (data: Float32Array, dims: number) =>
    data.subarray(id * vertexCount * dims, (id + 1) * vertexCount * dims)
  // Two damped rotational degrees of freedom at each bend. The centreline
  // integrates unit-length links so its length remains fixed as the ends swing.
  const bends = Array.from({ length: tails.length * segments }, () => ({
    yaw: 0,
    pitch: 0,
    yawRate: 0,
    pitchRate: 0,
  }))
  return {
    id,
    visible: false,
    positions: slot(coordinates, 3),
    normals: slot(shading, 3),
    colors: slot(tints, 4),
    uv: slot(texcoords, 2),
    bends,
    color: -1,
    short: false,
    scale: 0,
    lastYaw: 0,
    flowX: 0,
    flowZ: 0,
    extension: 0,
    flutter: 0,
  }
}

type Ribbon = ReturnType<typeof createRibbon>

function dye(r: Ribbon, tint: number, scale: number, short: boolean) {
  r.color = tint
  r.scale = scale
  r.short = short
  for (const [k, { length, width }] of cuts[r.id].panels.entries()) {
    for (let i = 0; i <= segments; i++) {
      for (let j = 0; j < ring; j++) {
        const f = i / segments
        const v = across[Math.min(j, ring - 1 - j)]
        const index = k * count + i * ring + j
        const gold = Math.abs(v) === 0.95
        const rgb = gold ? 0xd5a966 : tint
        const crease = Math.cos(v * 7.2 - f * 3 + k * 0.47)
        const fold = 0.78 + 0.11 * crease - 0.059 * Math.sin(v * 11 + f * 4) - k * 0.075 - 0.065 * (1 - f)
        const value = gold ? 0.72 : fold * (Math.abs(v) > 0.88 ? 0.79 : 1)
        r.colors[4 * index] = (((rgb >> 16) & 255) * value) / 255
        r.colors[4 * index + 1] = (((rgb >> 8) & 255) * value) / 255
        r.colors[4 * index + 2] = ((rgb & 255) * value) / 255
        r.colors[4 * index + 3] = actorSlot(r.id)
        r.uv[2 * index] = f * length * 2 * scale * (short ? .79 : 1)
        r.uv[2 * index + 1] = (v + 1) * width * scale * (short ? .82 : 1)
      }
    }
  }
}

/** One shared mesh, one pair of persistent strips per archer. */
export class Scarf {
  private readonly ribbons: Ribbon[]
  readonly mesh: Mesh
  private readonly data = new VertexData()
  private changed = false

  constructor(
    scene: Scene,
    light: Lighting,
    private game: GameSimulation,
  ) {
    const total = game.actors.length * vertexCount
    if (total > 0xffff) throw new RangeError('Scarf batch exceeds the 16-bit vertex range')
    const positions = (this.data.positions = new Float32Array(total * 3))
    const normals = (this.data.normals = new Float32Array(total * 3))
    const colors = (this.data.colors = new Float32Array(total * 4))
    const uv = (this.data.uvs = new Float32Array(total * 2))
    const faces = (this.data.indices = new Uint16Array(indices.length * game.actors.length))
    this.ribbons = game.actors.map(({ id }) => {
      const base = id * vertexCount
      for (let i = 0; i < indices.length; i++) faces[id * indices.length + i] = indices[i] + base
      return createRibbon(id, positions, normals, colors, uv)
    })
    this.mesh = new Mesh('scarf tails', scene)
    this.data.applyToMesh(this.mesh, true)
    this.mesh.isPickable = false
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.doNotSyncBoundingInfo = true
    this.mesh.material = light.surface('scarf')
    light.cast(this.mesh)
  }

  resetFilm() {
    for (const ribbon of this.ribbons) {
      ribbon.visible = false
      ribbon.positions.fill(0)
    }
  }

  update(actor: Actor, root: Vec3, color: number, dt: number, visible: boolean, scale = actor.scale, shoulder = 0): void {
    const r = this.ribbons[actor.id]
    const { positions, normals } = r
    const reset = !r.visible
    if (!visible || scale <= 0.03) {
      if (!reset) positions.fill(0)
      r.visible = false
      return
    }
    r.visible = true
    const anchor = moveCircle(
      this.game.maze,
      actor,
      { x: root.x - actor.x, z: root.z - actor.z },
      0.11 * scale,
    )
    const short = actor.role === 'assassin'
    if (r.color !== color || Math.abs(r.scale - scale) > 0.01 || r.short !== short) {
      dye(r, color, scale, short)
      this.changed = true
    }

    const sin = Math.sin(actor.yaw),
      cos = Math.cos(actor.yaw)
    const turn = actor.yaw - r.lastYaw
    const yawImpulse = reset ? 0 : clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -0.48, 0.48)
    r.lastYaw = actor.yaw
    // Relative wind retains its world direction through a turn. Losing tension
    // closes the folds quickly; the free ends take longer to stream out again.
    const follow = reset ? 1 : 1 - Math.exp(-10 * dt)
    const breeze = windAt(this.game.time)
    r.flowX += ((actor.vx - .53 * breeze.x) / SPEEDS[0] - r.flowX) * follow
    r.flowZ += ((actor.vz - .53 * breeze.z) / SPEEDS[0] - r.flowZ) * follow
    const right = cos * r.flowX - sin * r.flowZ
    const forward = sin * r.flowX + cos * r.flowZ
    const speed = clamp(Math.hypot(right, forward), 0, 2)
    r.extension *= Math.exp(-Math.abs(yawImpulse) * 0.88)
    const relax = speed > r.extension ? 5.6 : 10
    r.extension += (speed - r.extension) * (reset ? 1 : 1 - Math.exp(-dt * relax))
    const stretch = clamp(r.extension, 0, 1.6)
    const substeps = Math.max(1, Math.ceil(Math.min(0.075, dt) * 90))
    const h = Math.min(0.075, dt) / substeps
    const time = this.game.time
    const soaked = clamp((weatherAt(time).wet - .54) / .46, 0, 1)
    if (reset) r.flutter = time
    else r.flutter += Math.max(0, dt) * (1 + 0.55 * Math.max(0, stretch - 1))
    const cut = cuts[actor.id]
    const gust = 0.5 + 0.5 * Math.sin(time * 1.8 + actor.id * 3.1)

    for (let k = 0; k < tails.length; k++) {
      const length = cut.panels[k].length * (short ? .79 : 1)
      const width = cut.panels[k].width * (short ? .82 : 1)
      const link = length / segments
      let x = 0,
        z = 0,
        y = k ? -0.024 : 0.017
      let world = anchor
      for (let i = 0; i <= segments; i++) {
        const t = i / segments
        const phase = r.flutter * cut.flutter * (4.89 + k * 0.51) + actor.id * 2 + k * 1.1 - t * 7.1
        const pulse = Math.sin(phase)
        const lift =
          (0.09 + stretch * 0.28 + gust * 0.095) * pulse +
          (0.036 + stretch * 0.036) * Math.cos(1.9 * phase - t * 2.1)
        let yaw = -0.15,
          pitch = -0.165 - 0.23 * k + Math.min(stretch, 1.35) * 0.21
        if (i) {
          // Clear the quiver on the left before allowing the airstream to turn
          // the cloth back. Distal joints respond more slowly than the knot.
          const ramp = clamp((t * length - 0.076) * (4.3 - Math.min(stretch, 1.35) * 1.36), 0, 1)
          const trail = ramp * ramp * (3 - 2 * ramp)
          const restYaw = clamp(
            0.58 + k * 0.15 + cut.drape + 0.35 * forward - 0.31 * right + 0.13 * Math.cos(phase),
            0.08,
            1.14,
          )
          const targetYaw = yaw + trail * (restYaw - yaw)
          const drape = -1.01 - 0.24 * t + k * 0.13 - .48 * cut.drape
          const flight = 0.21 - 0.46 * t + k * 0.04
          const angle = lift * (1 - .24 * soaked) + drape - .092 * soaked +
            (flight - drape) * Math.min(stretch, 1.35) - (actor.hp ? 0 : 0.39)
          const targetPitch = clamp(pitch + trail * angle, -1.45, 0.43)
          const bend = r.bends[k * segments + i - 1]
          if (reset) {
            bend.yaw = targetYaw
            bend.pitch = targetPitch
            bend.yawRate = bend.pitchRate = 0
          }
          bend.yawRate += yawImpulse * 19 * t
          const frequency = (37 - 20 * t) * (1 - .14 * soaked)
          const drag = Math.exp(-1.27 * frequency * h)
          for (let n = 0; n < substeps; n++) {
            bend.yawRate = (bend.yawRate + (targetYaw - bend.yaw) * frequency ** 2 * h) * drag
            bend.pitchRate = (bend.pitchRate + (targetPitch - bend.pitch) * frequency ** 2 * h) * drag
            bend.yaw = clamp(bend.yaw + h * bend.yawRate, -0.25, 1.48)
            bend.pitch += h * bend.pitchRate
          }
          yaw = bend.yaw
          pitch = bend.pitch
        }
        // The first third travels around the leading shoulder, in front of
        // the quiver mouth. Release the rest into the slower wind solution
        // gradually so a draw cannot sweep the ribbon through the shafts.
        const locked = clamp((.67 - t * length) / .326, 0, 1)
        yaw -= (shoulder * .84 + .084) * locked * locked * (3 - 2 * locked)
        const sy = Math.sin(yaw),
          cy = Math.cos(yaw)
        const sp = Math.sin(pitch),
          cp = Math.cos(pitch)
        if (i) {
          const dx = -link * cy * cp
          const dz = -link * sy * cp
          const projected = moveCircle(
            this.game.maze,
            world,
            {
              x: (cos * dx + sin * dz) * scale,
              z: (cos * dz - sin * dx) * scale,
            },
            width * 0.65 * scale,
          )
          x = ((projected.x - anchor.x) * cos - (projected.z - anchor.z) * sin) / scale
          z = ((projected.x - anchor.x) * sin + (projected.z - anchor.z) * cos) / scale
          const planar = ((projected.x - world.x) ** 2 + (projected.z - world.z) ** 2) / (scale * scale)
          // A wall redirects excess length downwards instead of stretching through it.
          const slack = Math.max(0, dx * dx + dz * dz - planar)
          y += slack < 1e-8 ? link * sp : -Math.sqrt(Math.max(0, link * link - planar))
          world = projected
        }

        const twist =
          0.19 -
          0.33 * k +
          t * (0.19 + 0.27 * stretch) * Math.sin(phase + 0.61) +
          0.087 * Math.cos(phase * 1.7)
        const st = Math.sin(twist),
          ct = Math.cos(twist)
        const half = width * (0.37 + 0.14 * Math.sin(t * Math.PI) - 0.043 * t + 0.03 * Math.sin(phase * 2.2))
        const notch = 0.071 * clamp((t - 0.7) / 0.3, 0, 1) ** 2
        const pinchAngle = -t * 3 + k * .47 + .68 * pulse
        const foldAngle = t * 4 + .54 * pulse
        const pinchCos = Math.cos(pinchAngle), pinchSin = Math.sin(pinchAngle)
        const foldCos = Math.cos(foldAngle), foldSin = Math.sin(foldAngle)
        const rippleCos = Math.cos(phase * 2.3), rippleSin = Math.sin(phase * 2.3)
        for (let j = 0; j < waves.length; j++) {
          const w = waves[j], v = w.x
          const pinch = w.pinchCos * pinchCos - w.pinchSin * pinchSin
          const fold = w.foldSin * foldCos + w.foldCos * foldSin
          const ridge = (.014 * pinch + .006 * fold) * w.taper
          const split = notch * (w.notch + w.fray * Math.max(0, (t - .92) / .08))
          const ripple = .003 * (w.rippleSin * rippleCos + w.rippleCos * rippleSin) * t
          for (let face = 0; face < 2; face++) {
            const depth = ridge + (face ? -0.0019 : 0.0019)
            const rise = v * half * ct - depth * st + ripple
            const side = v * half * st + depth * ct
            const along = rise * sp + split * cp
            const p = 3 * (k * count + i * ring + (face ? ring - 1 - j : j))
            const xLocal = x + cy * along + sy * side
            const zLocal = z + sy * along - cy * side
            positions[p] = anchor.x + (cos * xLocal + sin * zLocal) * scale
            positions[p + 1] = root.y + (y + rise * cp - split * sp) * scale
            positions[p + 2] = anchor.z + (cos * zLocal - sin * xLocal) * scale
          }
        }
      }
    }

    garmentNormals(positions, indices, normals)
  }

  flush() {
    this.mesh.updateVerticesData('position', this.data.positions!)
    this.mesh.updateVerticesData('normal', this.data.normals!)
    if (this.changed) {
      this.mesh.updateVerticesData('color', this.data.colors!)
      this.mesh.updateVerticesData('uv', this.data.uvs!)
      this.changed = false
    }
  }
}
