import { Frustum } from '@babylonjs/core/Maths/math.frustum'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE, VISION, WALL_HEIGHT } from '../config/balance'
import { distanceSq } from '../core/math'
import type { Actor, Maze } from '../core/types'
import type { Batch } from './Batch'
import type { Lighting } from './Lighting'

type Buffers = ReturnType<Batch['staticInstances']>
type Section = { region: Region; matrices: Float32Array; colors: Float32Array }
const VISIBLE = 1, REFLECTED = 2, SHADOW = 3
// Shadow projection in surface.vert is +/-17 m across and +/-52 m deep.
// The extra distance is a *cache margin*, never a change in shadow range.
const halfWidth = 17, halfDepth = 52
const travel = .61, lift = .26, angular = .108, track = 2
const wind = .06 // includes the vertical and horizontal motion of leaves

class Region {
  readonly min = new Vector3(Infinity, Infinity, Infinity)
  readonly max = new Vector3(-Infinity, -Infinity, -Infinity)
  readonly center = new Vector3()
  readonly extent = new Vector3()
  radius = 0
  pass = 0
  changed = false

  add(x: number, y: number, z: number, rx: number, ry: number, rz: number) {
    this.min.minimizeInPlaceFromFloats(x - rx - wind, y - ry - wind, z - rz - wind)
    this.max.maximizeInPlaceFromFloats(x + rx + wind, y + ry + wind, z + rz + wind)
  }
  finish() {
    Vector3.CenterToRef(this.min, this.max, this.center)
    this.max.subtractToRef(this.center, this.extent)
    this.radius = this.extent.length() + .01
  }

  // Project the box onto a light axis. A tall tree should not keep
  // several extra metres of low masonry in the moon map.
  support(axis: Vector3) {
    return Math.abs(axis.x) * this.extent.x + Math.abs(axis.y) * this.extent.y +
      Math.abs(axis.z) * this.extent.z + .01
  }
}

// Form runs in original draw order. Never reorder two potentially coplanar
// surfaces in the colour or glow passes. Bounds include non-unit source
// primitives, mirrored ivy and the full width of rotated stonework.
function partition(buffers: Buffers, regions: Map<number, Region>) {
  const { mesh } = buffers
  const count = mesh.thinInstanceCount
  const m = buffers.matrices.slice(0, count * 16)
  const c = buffers.colors.slice(0, count * 4)
  const box = mesh.getBoundingInfo().boundingBox
  const b = box.center, r = box.extendSize
  const sections: Section[] = []
  let previous: Region | undefined, first = 0
  function end(i: number) {
    if (!previous) return
    sections.push({ region: previous, matrices: m.subarray(first * 16, i * 16), colors: c.subarray(first * 4, i * 4) })
    first = i
  }
  for (let i = 0; i < count; i++) {
    const k = i * 16
    const x = m[k + 12] + m[k] * b.x + m[k + 4] * b.y + m[k + 8] * b.z
    const y = m[k + 13] + m[k + 1] * b.x + m[k + 5] * b.y + m[k + 9] * b.z
    const z = m[k + 14] + m[k + 2] * b.x + m[k + 6] * b.y + m[k + 10] * b.z
    const rx = Math.abs(m[k]) * r.x + Math.abs(m[k + 4]) * r.y + Math.abs(m[k + 8]) * r.z
    const ry = Math.abs(m[k + 1]) * r.x + Math.abs(m[k + 5]) * r.y + Math.abs(m[k + 9]) * r.z
    const rz = Math.abs(m[k + 2]) * r.x + Math.abs(m[k + 6]) * r.y + Math.abs(m[k + 10]) * r.z
    const top = y + ry + wind
    const band = top < WALL_HEIGHT ? 0 : top < WALL_HEIGHT + .83 ? 1 : 2
    const key = Math.round(x / CELL) + (SIZE + 1) * Math.round(z / CELL) + band * (SIZE + 1) ** 2
    let region = regions.get(key)
    if (!region) regions.set(key, region = new Region())
    region.add(x, y, z, rx, ry, rz)
    if (region !== previous) {
      end(i)
      previous = region
    }
  }
  end(count)
  return { ...buffers, sections, visible: count, reflected: count, total: count }
}

type Group = ReturnType<typeof partition>
function pack(g: Group) {
  // Pack once into three nested ranges. The moon sees all potential
  // casters. Water only needs the visible and mirror-only prefixes.
  // The main camera and glow share the shortest prefix.
  let n = 0
  for (let pass = VISIBLE; pass <= SHADOW; pass++) {
    for (const section of g.sections) {
      if (section.region.pass !== pass) continue
      g.matrices.set(section.matrices, n * 16)
      g.colors.set(section.colors, n * 4)
      n += section.colors.length / 4
    }
    // Zero instances means a *non-instanced* draw in Babylon. Keep one
    // clipped instance when no group intersects, avoiding a shader change.
    if (pass === VISIBLE) g.visible = Math.max(n, 1)
    if (pass === REFLECTED) g.reflected = Math.max(n, 1)
  }
  g.total = g.mesh.thinInstanceCount = Math.max(1, n)
  g.mesh.thinInstanceBufferUpdated('matrix')
  g.mesh.thinInstancePartialBufferUpdate('color', g.total, 0)
}

// Project the entire viewing box and target box through a line of cells.
// A wall can hide a cluster only when every path crosses solid stone below
// its top. Testing both endpoint extremes retains grazing corner reveals.
function blocked(maze: Maze, from: number, side: number, height: number, top: number,
                 lo: number, hi: number, left: number, right: number, step: number, travel: number) {
  const sign = lo > from ? 1 : -1
  const near = sign * ((sign > 0 ? lo : hi) - from)
  const far = sign * ((sign > 0 ? hi : lo) - from)
  const cross = step === 1 ? SIZE : 1
  for (let i = Math.floor(from / CELL) + sign; i >= 0 && i < SIZE; i += sign) {
    const d = sign * ((i + .5) * CELL - from)
    if (d >= near - .01) return false
    const a = (d - travel) / (far - travel), b = (d + travel) / (near + travel)
    if (height + (top - height) * (top > height ? b : a) >= WALL_HEIGHT - .01) continue
    const min = side - travel, max = side + travel
    const x = min + (left - min) * (left > min ? a : b)
    const y = max + (right - max) * (right > max ? b : a)
    const first = Math.floor((x - .01) / CELL), last = Math.floor((y + .01) / CELL)
    if (first < 0 || last >= SIZE) continue
    let j = first
    while (j <= last && maze.walls[i * step + j * cross]) j++
    if (j > last) return true
  }
  return false
}

function occluded(maze: Maze, eye: Vector3, { min, max }: Region, pad = travel, rise = lift) {
  return blocked(maze, eye.x, eye.z, eye.y + rise, max.y, min.x, max.x, min.z, max.z, 1, pad) ||
    blocked(maze, eye.z, eye.x, eye.y + rise, max.y, min.z, max.z, min.x, max.x, SIZE, pad)
}

// A rig can be ignored only if a full wall hides *all* of it, and neither
// its shadow nor its wet-stone reflection can enter the current frame.
// Don't cull by heading. A fast turn must never catch a resetting scarf.
export function rigVisibility(maze: Maze, moon: Vector3) {
  const right = Vector3.Cross(Vector3.Up(), moon).normalize()
  const box = new Region()
  const visible = new Uint8Array(8).fill(1)
  return (actor: Actor, player: Actor, eye?: Vector3) => {
    if (!eye || !actor.id) return true
    // Leave another metre before retiring an active rig. Return it early
    // enough to settle the cloth before the first clear line of sight.
    const margin = visible[actor.id]
    visible[actor.id] = 1
    if (distanceSq(actor, player) <= (VISION + margin) ** 2 ||
        distanceSq(actor, eye) <= (17 + margin) ** 2) return true
    const { x, z } = actor
    const dx = x - player.x, dz = z - player.z
    const radius = 3.1 + margin
    // Use the current simulation anchor, not last frame's snapped light
    // centre. Include the snap, equipment and vertical span at full scale.
    const support = Math.SQRT2 * radius + .05
    if (Math.abs(dx * right.x + dz * right.z) <= halfWidth + support &&
        Math.abs(dx * moon.x + dz * moon.z) <= halfDepth + support + 2) return true
    box.min.set(x - radius, 0, z - radius)
    box.max.set(x + radius, actor.hp ? 3 * actor.scale + .25 : 4.9, z + radius)
    // Rigs retain a wider margin to let cloth settle before a reveal.
    if (!occluded(maze, eye, box, 1.2, .55)) return true
    visible[actor.id] = 0
    return false
  }
}

// Opaque walls first. Delay the expensive wet floor and the horizon until
// nearer surfaces can reject their pixels. The sky does not write depth, so
// distant ridges must follow it. Preserve material grouping for everything
// else and leave transparent sorting and all offscreen passes untouched.
export function orderCourtyard(scene: Scene) {
  const order = new Map([
    [scene.getMeshByName('walls'), -1],
    [scene.getMeshByName('courtyard'), 1],
    [scene.getMeshByName('sky'), 2],
    [scene.getMeshByName('pine ridges'), 3],
  ] as const)
  scene.setRenderingOrder(0, (a, b) => {
    const x = a.getMesh(), y = b.getMesh()
    return (order.get(x) ?? 0) - (order.get(y) ?? 0) ||
      (x.material?.uniqueId ?? x.uniqueId) - (y.material?.uniqueId ?? y.uniqueId)
  })
}

export function cullRuins(
  scene: Scene,
  maze: Maze,
  light: Pick<Lighting, 'moon' | 'shadowOrigin'> & Partial<Pick<Lighting, 'hasPool' | 'poolPass'>>,
  batches: Pick<Batch, 'mesh' | 'staticInstances'>[],
) {
  if (!light.shadowOrigin || !light.moon) return
  const regions = new Map<number, Region>()
  const groups = batches.filter(b => b.mesh.thinInstanceCount).map(b => partition(b.staticInstances(), regions))
  for (const region of regions.values()) region.finish()
  const eye = new Vector3(), origin = new Vector3()
  const right = Vector3.Cross(Vector3.Up(), light.moon).normalize()
  const up = Vector3.Cross(light.moon, right).normalize()
  const offset = new Vector3()
  const planes = Frustum.GetPlanes(Matrix.Identity())
  const saved = Frustum.GetPlanes(Matrix.Identity())
  let dirty = true, reflecting = false
  // Rotating a plane normal by delta changes the signed distance by at
  // most |delta| * |point-eye|. This padding also handles zoom, resizing
  // and rotations across the +/-pi yaw discontinuity.
  function inView(region: Region) {
    // Distance to the cached frustum bounds the live one. A rotating
    // plane can gain at most angular * radius of box support during a
    // cache hit. A sphere remains tighter for almost cubic regions.
    const pad = travel + angular * offset.length()
    const radius = region.radius
    for (let i = 2; i < planes.length; i++) {
      const normal = planes[i].normal
      const gap = -Vector3.Dot(normal, offset) - pad
      if (gap > radius) return false
      if (gap > angular * radius && gap > region.support(normal) + angular * radius) return false
    }
    return true
  }

  function update() {
    const camera = scene.activeCamera
    if (!camera) return
    Frustum.GetPlanesToRef(camera.getTransformationMatrix(), planes)
    const current = light.shadowOrigin
    const reflected = !!light.hasPool
    if (!dirty && reflected === reflecting && Vector3.DistanceSquared(eye, camera.position) < travel * travel &&
        Math.abs(eye.y - camera.position.y) < lift &&
        Vector3.DistanceSquared(origin, current) < track * track &&
        planes.every((p, i) => Vector3.DistanceSquared(p.normal, saved[i].normal) < angular * angular)) return
    origin.copyFrom(current)
    eye.copyFrom(camera.position)
    for (let i = 0; i < planes.length; i++) saved[i].normal.copyFrom(planes[i].normal)
    let changes = dirty
    reflecting = reflected
    for (const region of regions.values()) {
      region.center.subtractToRef(eye, offset)
      let pass = inView(region) ? VISIBLE : 0
      if (!pass && reflected) {
        // A high arch outside the camera can still fall in a puddle.
        // Reflect its bounds in Y. The actual camera-to-water-to-arch
        // path never rises above the direct segment, so the same solid
        // wall test is conservative for both paths.
        offset.y = -region.center.y - eye.y
        if (inView(region)) pass = REFLECTED
      }
      if (!pass || occluded(maze, eye, region)) {
        region.center.subtractToRef(origin, offset)
        const width = halfWidth + track
        pass = Math.abs(Vector3.Dot(right, offset)) < width + region.support(right) &&
          Math.abs(Vector3.Dot(up, offset)) < width + region.support(up) &&
          Math.abs(Vector3.Dot(light.moon, offset)) < halfDepth + track + region.support(light.moon) ? SHADOW : 0
      }
      region.changed = dirty || pass !== region.pass
      if (region.changed) changes = true
      region.pass = pass
    }
    if (changes) {
      for (const group of groups) {
        if (group.sections.some(s => s.region.changed)) pack(group)
      }
    }
    dirty = false
  }

  // The moon map is a scene render target. The camera's glow layer runs
  // after onBeforeCameraRender, so both colour passes see the same prefix.
  scene.onBeforeRenderObservable.add(() => {
    update()
    for (const g of groups) g.mesh.thinInstanceCount = g.total
  })
  const pool = light.poolPass?.add(() => {
    for (const g of groups) g.mesh.thinInstanceCount = g.reflected
  })
  scene.onBeforeCameraRenderObservable.add(() => {
    for (const g of groups) g.mesh.thinInstanceCount = g.visible
  })
  const restored = scene.getEngine().onContextRestoredObservable
  const observer = restored.add(() => { dirty = true })
  scene.onDisposeObservable.add(() => {
    observer.remove()
    pool?.remove()
  })
}
