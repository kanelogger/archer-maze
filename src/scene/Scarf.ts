import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { actorSlot } from './Batch'
import { bellWind, bellPressure, type BellWind } from './BellWind'
import { garmentIndices, garmentNormals } from './GarmentNormals'
import type { Scene } from '@babylonjs/core/scene'
import { SPEEDS } from '../config/balance'
import { moveCircle } from '../core/collision'
import { stepIndex } from '../core/Footing'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp } from '../core/math'
import { weatherAt, windAt } from '../core/Weather'
import type { Actor, Vec2, Vec3 } from '../core/types'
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
function smooth(t: number) {
  const x = clamp(t, 0, 1)
  return x * x * (3 - 2 * x)
}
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
    flowY: 0,
    flowZ: 0,
    crosswind: 0,
    clearance: 0,
    extension: 0,
    flutter: 0,
  }
}

type Ribbon = ReturnType<typeof createRibbon>

export interface ScarfFit {
  hip: Vec3
  chest: Vec3
  head: Vec3
  quiver?: { foot: Vec3; rim: Vec3; nock: Vec3 }
  wave?: BellWind
}

/** One padded segment of the wearer's silhouette in collar coordinates.
 * Divert only the component of a link pointing into the obstacle. Clamp
 * on its tangent plane, retaining the exact length and the loose twist. */
class Guide {
  private x = 0
  private y = 0
  private z = 0
  private dx = 0
  private dy = 0
  private dz = 0
  private inverse = 0
  constructor(private radius: number) {}

  set(p: Vec3, q: Vec3, origin: Vec2, y: number, scale: number, sn: number, cs: number) {
    this.x = ((p.x - origin.x) * cs - (p.z - origin.z) * sn) / scale
    this.y = (p.y - y) / scale
    this.z = ((p.z - origin.z) * cs + (p.x - origin.x) * sn) / scale
    this.dx = ((q.x - p.x) * cs - (q.z - p.z) * sn) / scale
    this.dy = (q.y - p.y) / scale
    this.dz = ((q.z - p.z) * cs + (q.x - p.x) * sn) / scale
    this.inverse = 1 / Math.max(1e-7, this.dx * this.dx + this.dy * this.dy + this.dz * this.dz)
  }

  deflect(x: number, y: number, z: number, link: number, direction: Vec3) {
    let nx = x - this.x, ny = y - this.y, nz = z - this.z
    const t = clamp((nx * this.dx + ny * this.dy + nz * this.dz) * this.inverse, 0, 1)
    nx -= t * this.dx
    ny -= t * this.dy
    nz -= t * this.dz
    const squared = nx * nx + ny * ny + nz * nz
    if (squared > (this.radius + link) ** 2 || squared < 1e-10) return false
    const length = Math.sqrt(squared)
    nx /= length
    ny /= length
    nz /= length
    const dot = nx * direction.x + ny * direction.y + nz * direction.z
    const outward = Math.min(.91, (this.radius - length) / link)
    if (dot >= outward) return false
    const factor = Math.sqrt((1 - outward * outward) / Math.max(1e-10, 1 - dot * dot))
    direction.x = (direction.x - nx * dot) * factor + nx * outward
    direction.y = (direction.y - ny * dot) * factor + ny * outward
    direction.z = (direction.z - nz * dot) * factor + nz * outward
    return true
  }
}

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
  private readonly chest = new Guide(.202)
  private readonly hood = new Guide(.181)
  private readonly quiver = new Guide(.164)
  private readonly arrows = new Guide(.161)
  private readonly direction = { x: 0, y: 0, z: 0 }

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

  front(actor: Actor, time: number) {
    return actor.hp ? bellWind(this.game, actor, time) : undefined
  }

  update(actor: Actor, root: Vec3, color: number, dt: number, visible: boolean, scale = actor.scale, shoulder = 0,
    fit?: ScarfFit): void {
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
    if (fit) {
      this.chest.set(fit.hip, fit.chest, anchor, root.y, scale, sin, cos)
      this.hood.set(fit.head, fit.head, anchor, root.y, scale, sin, cos)
      if (fit.quiver) {
        this.quiver.set(fit.quiver.foot, fit.quiver.rim, anchor, root.y, scale, sin, cos)
        this.arrows.set(fit.quiver.rim, fit.quiver.nock, anchor, root.y, scale, sin, cos)
      }
    }
    const turn = actor.yaw - r.lastYaw
    const yawImpulse = reset ? 0 : clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -0.48, 0.48)
    r.lastYaw = actor.yaw
    // Relative wind retains its world direction through a turn. Losing tension
    // closes the folds quickly; the free ends take longer to stream out again.
    const stepping = stepIndex(actor) >= 0
    const follow = reset ? 1 : 1 - Math.exp(-(stepping ? 32 : 10) * dt)
    const breeze = windAt(this.game.time)
    r.flowX += ((actor.vx - .53 * breeze.x) / SPEEDS[0] - r.flowX) * follow
    r.flowY += (actor.vy / SPEEDS[0] - r.flowY) * follow
    r.flowZ += ((actor.vz - .53 * breeze.z) / SPEEDS[0] - r.flowZ) * follow
    const right = cos * r.flowX - sin * r.flowZ
    const forward = sin * r.flowX + cos * r.flowZ
    const speed = clamp(Math.hypot(right, forward), 0, 2)
    // A lateral rush must be able to stream the cloth to either side of
    // the back. Lift the leading fold above the fletching before it crosses
    // the quiver, and keep that clearance as the free end springs back.
    const crosswind = smooth((-right - .27) / 1.04)
    r.crosswind += (crosswind - r.crosswind) * (reset ? 1 : 1 - Math.exp(-dt * 26))
    const rise = smooth((-right - .08) / .72)
    r.clearance = reset ? rise : Math.max(rise, r.clearance * Math.exp(-dt * 5.8))
    r.extension *= Math.exp(-Math.abs(yawImpulse) * 0.88)
    const relax = speed > r.extension ? stepping ? 18 : 5.6 : 10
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
    const wave = fit?.wave
    const waveX = wave ? actor.x - wave.x : 0
    const waveZ = wave ? actor.z - wave.z : 0
    const waveSpan = wave ? Math.max(.8, Math.hypot(waveX, waveZ)) : 1
    const pushRight = (cos * waveX - sin * waveZ) / waveSpan
    const pushFront = (sin * waveX + cos * waveZ) / waveSpan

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
          const normal = yaw + trail * (restYaw - yaw)
          const turn = smooth((t * length - (short ? .026 : .113)) / (short ? .314 : .436))
          const swept = yaw + turn * (3.03 - .19 * forward + .095 * Math.cos(phase))
          const pressure = wave ? bellPressure(wave, world, root.y + y * scale) * t : 0
          let targetYaw = normal + (swept - normal) * r.crosswind
          if (pressure) targetYaw += .84 * pressure *
            (pushRight * Math.sin(targetYaw) - pushFront * Math.cos(targetYaw))
          const drape = -1.01 - 0.24 * t + k * 0.13 - .48 * cut.drape
          const flight = 0.21 - 0.46 * t + k * 0.04
          const angle = lift * (1 - .24 * soaked) + drape - .092 * soaked +
            (flight - drape) * Math.min(stretch, 1.35) - (actor.hp ? 0 : 0.39)
          const liftOver = short ? 0 : r.clearance * (1 - smooth((t * length - .35) / .23))
          const falling = -.31 * clamp(r.flowY, -1, 1) * trail
          const targetPitch = clamp(pitch + trail * angle + falling + .207 * liftOver + .82 * pressure -
            .139 * r.crosswind * trail, -1.45, .45)
          const bend = r.bends[k * segments + i - 1]
          if (reset) {
            bend.yaw = targetYaw
            bend.pitch = targetPitch
            bend.yawRate = bend.pitchRate = 0
          }
          bend.yawRate += yawImpulse * 19 * t
          const frequency = (37 - 20 * t + 13 * r.clearance + (stepping ? 6 : 0) +
            13 * Math.abs(pressure)) * (1 - .14 * soaked)
          const drag = Math.exp(-1.27 * frequency * h)
          for (let n = 0; n < substeps; n++) {
            bend.yawRate = (bend.yawRate + (targetYaw - bend.yaw) * frequency ** 2 * h) * drag
            bend.pitchRate = (bend.pitchRate + (targetPitch - bend.pitch) * frequency ** 2 * h) * drag
            bend.yaw = clamp(bend.yaw + h * bend.yawRate, -.25, 3.32)
            bend.pitch += h * bend.pitchRate
          }
          yaw = bend.yaw
          pitch = bend.pitch
        }
        // Lead the first few folds behind the hood, on the free side
        // of the quiver. Let the rest follow the simulated crosswind.
        // A loaded arrow and the drawing wrist pass in front of this seam.
        if (fit?.quiver) {
          const knot = 1 - smooth((t * length - .29) / .27)
          yaw += (1.727 + .092 * k - yaw) * knot
          pitch -= .163 * knot
        } else {
          const locked = smooth((.67 - t * length) / .326)
          yaw -= (shoulder * .84 + .084) * locked
        }
        let sy = Math.sin(yaw),
          cy = Math.cos(yaw)
        let sp = Math.sin(pitch),
          cp = Math.cos(pitch)
        if (i) {
          if (fit) {
            const dir = this.direction
            dir.x = -cy * cp
            dir.y = sp
            dir.z = -sy * cp
            let bent = this.hood.deflect(x, y, z, link, dir)
            if (t * length > .112) bent = this.chest.deflect(x, y, z, link, dir) || bent
            if (fit.quiver) {
              bent = this.quiver.deflect(x, y, z, link, dir) || bent
              bent = this.arrows.deflect(x, y, z, link, dir) || bent
            }
            if (bent) {
              cp = Math.max(.00001, Math.hypot(dir.x, dir.z))
              sp = dir.y
              cy = -dir.x / cp
              sy = -dir.z / cp
            }
          }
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
