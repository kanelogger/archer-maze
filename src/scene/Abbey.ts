import { meterFor } from './LightMeter'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE } from '../config/balance'
import { rng } from '../core/math'
import { lightning, weatherAt, windAt } from '../core/Weather'
import { media } from '../media'
import { lunarShadow, spectrum } from './Eclipse'
import { moonDirection } from './Sky'

type Point = [number, number, number]
type Profile = [number, number]
type Plane = (u: number, y: number, d: number) => Point
const turn = Math.PI * 2
const center = (CELL * SIZE) / 2
const floor = 10.1

// The west front is set at a three-quarter angle over the ravine. The
// whole structure occupies a single promontory outside the arena. Its
// windows are actual openings: the opposite arcade and mountains move
// independently behind them when the player crosses the courtyard.
function buildAbbey() {
  const random = rng(0x5432e4)
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = []
  const uvs: number[] = [],
    surface: number[] = []
  const windows: { center: Point; height: number; strength: number }[] = []
  const face = (u: number, y: number, z: number): Point => [u, y, z]
  const front =
    (d: number, sign = 1): Plane =>
    (u, y, v) => [u, y, d + sign * v]
  const end =
    (x: number, sign = 1): Plane =>
    (u, y, v) => [x + sign * v, y, u]

  // Normal, texture and shade are shared across each dressed face.
  // The cliff and trees use negative tags, the masonry zero. Positive
  // values are transmitted light through leaded glass.
  function panel(a: Point, b: Point, c: Point, d: Point, shade: number, material = 0) {
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2]
    const vx = d[0] - a[0],
      vy = d[1] - a[1],
      vz = d[2] - a[2]
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx
    const length = Math.hypot(nx, ny, nz)
    if (length < 0.000001) return
    const row = Math.abs(ny) > Math.max(Math.abs(nx), Math.abs(nz))
    const side = Math.abs(nz) > Math.abs(nx)
    const index = positions.length / 3
    const triangle = Math.abs(c[0] - d[0]) + Math.abs(c[1] - d[1]) + Math.abs(c[2] - d[2]) < 0.000001
    for (const p of triangle ? [a, b, c] : [a, b, c, d]) {
      positions.push(...p)
      normals.push(nx / length, ny / length, nz / length)
      uvs.push(row || side ? p[0] : p[2], row ? p[2] : p[1])
      surface.push(shade, material, 0)
    }
    indices.push(index, index + 1, index + 2)
    if (!triangle) indices.push(index, index + 2, index + 3)
  }

  function plane(map: Plane) {
    function prism(section: Profile[], d: number, depth: number, shade = 1) {
      const lo = section.map(([x, y]) => map(x, y, d - depth * 0.5))
      const hi = section.map(([x, y]) => map(x, y, d + depth * 0.5))
      const value = shade * (0.902 + 0.17 * random())
      panel(lo[3], lo[2], lo[1], lo[0], value)
      panel(hi[0], hi[1], hi[2], hi[3], value)
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4
        panel(lo[i], lo[j], hi[j], hi[i], value * 0.88)
      }
    }
    function block(x: number, y: number, d: number, w: number, h: number, depth: number, shade = 1) {
      const left = x - w * 0.5,
        right = x + w * 0.5,
        lo = y - h * 0.5,
        hi = y + h * 0.5
      prism(
        [
          [left, lo],
          [right, lo],
          [right, hi],
          [left, hi],
        ],
        d,
        depth,
        shade,
      )
    }
    function link(a: Profile, b: Profile, d: number, w: number, depth: number, shade = 1) {
      const deltaX = b[0] - a[0],
        deltaY = b[1] - a[1]
      const s = (w * 0.5) / Math.hypot(deltaX, deltaY),
        x = -s * deltaY,
        y = s * deltaX
      prism(
        [
          [a[0] + x, a[1] + y],
          [b[0] + x, b[1] + y],
          [b[0] - x, b[1] - y],
          [a[0] - x, a[1] - y],
        ],
        d,
        depth,
        shade,
      )
    }
    function glass(shape: Profile[], d: number, light: number) {
      const p = shape.map(([x, y]) => map(x, y, d))
      panel(p[0], p[1], p[2], p[3], 1, light)
    }
    // Build each lancet from two intersecting circular arcs. Inner and
    // outer curves meet on the centreline, including the final wedge.
    function lancet(
      x: number,
      base: number,
      spring: number,
      r: number,
      rib: number,
      d: number,
      depth: number,
      lit = 0,
      segments = 5,
    ) {
      const half = (base + spring) / 2
      if (lit) {
        glass(
          [
            [x - r, base],
            [x + r, base],
            [x + r, spring],
            [x - r, spring],
          ],
          d,
          lit,
        )
        windows.push({ center: map(x, half + 0.25, d), height: half - base + 0.25, strength: lit })
      }
      for (const s of [-1, 1]) {
        if (spring > base) block(x + s * (r + 0.5 * rib), half, d, rib, spring - base + 0.021, depth, 0.97)
        const point = (i: number, w: number): Profile => {
          const t = (i / segments) * Math.acos(0.34)
          const rad = w / (1 - 0.34)
          return [x + s * rad * (Math.cos(t) - 0.34), spring + rad * Math.sin(t)]
        }
        for (let k = 0; k < segments; k++) {
          const a = point(k, r),
            b = point(k + 1, r)
          prism([a, b, point(k + 1, r + rib), point(k, r + rib)], d, depth * (0.976 + 0.05 * random()), 1.08)
          if (lit) glass([[x, a[1]], a, b, [x, b[1]]], d, lit)
        }
      }
      return spring + (Math.sqrt(1 - 0.34 ** 2) * (r + rib)) / (1 - 0.34)
    }
    function ring(x: number, y: number, r: number, w: number, d: number, depth: number, n: number) {
      const point = (i: number, radius: number): Profile => [
        x + radius * Math.sin((turn * i) / n),
        y + radius * Math.cos((turn * i) / n),
      ]
      for (let i = 0; i < n; i++)
        prism([point(i, r), point(i + 1, r), point(i + 1, r + w), point(i, r + w)], d, depth, 1.14)
    }
    function finial(x: number, y: number, d: number, width: number, high: number) {
      block(x, y + high * 0.29, d, width * 0.76, high * 0.59, width, 0.93)
      block(x, y + high * 0.54, d, width, 0.31, width + 0.15, 1.23)
      prism(
        [
          [x - width * 0.45, y + high * 0.54],
          [x + width * 0.45, y + high * 0.54],
          [x + width * 0.066, y + high],
          [x - width * 0.066, y + high],
        ],
        d,
        width * 0.74,
        0.97,
      )
      block(x, y + high, d, 0.195, 0.28, 0.183, 1.02)
      if (high > 3.3) {
        block(x, y + high * 0.24, d, width * 0.923, 0.173, width * 1.14, 1.16)
        for (const s of [-1, 1]) {
          const u = x + s * width * 0.442
          block(u, y + high * 0.34, d, width * 0.146, high * 0.493, width * 0.69, 1.23)
          block(u, y + high * 0.633, d, width * 0.24, 0.197, width * 0.79, 0.9)
        }
      }
    }
    return { block, prism, link, glass, lancet, ring, finial }
  }

  // Each lower pier continues down to bedrock. The missing bays at the
  // eastern end retain a few springers, the courses above them have gone.
  const pitch = 5.12,
    origin = -17.8,
    aisle = 5.08
  for (const s of [-1, 1]) {
    const { block, lancet, prism, finial, ring, link } = plane(front(aisle * s, s))
    const survivor = s === 1 ? 3 : 4
    for (let i = 0; i <= 5; i++) {
      const x = origin + i * pitch
      const intact = i <= survivor
      const height = intact ? 12.7 + 0.3 * random() : 5.5 + 3.1 * random()
      block(x, floor + height * 0.5, 0, 1.05, height, 1.24)
      block(x, floor + height * 0.5, 0.688, 0.5, height, 0.34, 1.13)
      block(x, floor + height - 0.09, 0.11, 1.38, 0.39, 1.69, 1.12)
      block(x, floor + 1.06, 0.11, 1.68, 2.17, 1.47, 0.85)
      block(x, floor + 2.17, 0.17, 1.75, 0.24, 1.65, 1.11)
      if (intact) {
        block(x, 18.75, 0.12, 1.36, 0.37, 1.56, 1.1)
        if (i !== survivor || s < 0) finial(x, floor + height, 0.3, 0.81, 1.7 + random() * 0.75)
      } else block(x + 0.17, floor + height + 0.16, 0, 0.58, 0.44, 0.92)
      if (i === 5) continue
      const mid = x + 0.5 * pitch
      block(mid, floor + 0.62, 0, pitch, 1.34, 1.1, 0.87)
      if (i < survivor) {
        const light = i === 0 && s === 1 ? 0.72 : i === 1 && s < 0 ? 0.47 : 0
        const crown = lancet(mid, 11.33, 18.64, 2.074, 0.39, 0, 1.046)
        for (const side of [-1, 1]) lancet(mid + 0.966 * side, 11.31, 17.57, 0.846, 0.147, 0.04, 0.389, light, 4)
        ring(mid, 19.91, 0.633, 0.147, 0.055, 0.387, 12)
        // Carry the oculus on the central mullion and return its
        // upper shoulders into the two halves of the enclosing arch.
        block(mid, 18.389, 0.047, 0.173, 1.741, 0.411, 1.13)
        for (const side of [-1, 1]) {
          link([mid + side * 0.531, 20.36], [mid + side * 0.86, 20.93], 0.05, 0.154, 0.381)
          link([mid + side * 0.55, 19.46], [mid + side * 0.921, 18.911], 0.05, 0.131, 0.354)
        }
        block(mid, crown + 0.246, 0, pitch, 0.645, 1.21)
        block(mid, crown + 0.61, 0, pitch, 0.179, 1.45, 1.23)
        // Fill just the spandrels, preserving the through-opening.
        for (const sign of [-1, 1]) {
          const x = mid + sign * 2.274
          prism(
            [
              [x, 18.53],
              [x, 22.36],
              [mid, 22.36],
              [mid + sign * 1.88, 20.41],
            ],
            0,
            0.941,
            0.917,
          )
        }
      } else {
        const high = 2.13 + random() * 2.27
        for (const sign of [-1, 1]) {
          const x = mid + sign * 2.188
          prism(
            [
              [x, 11.31],
              [x - sign * 1.86, 11.31],
              [x - sign * 1.86, 11.97],
              [x, 11.31 + high],
            ],
            0,
            0.831,
            0.86,
          )
        }
      }
    }
  }

  // Flying buttresses land on their own outboard piers. The undersides
  // rise in five short tangent segments towards the nave shoulders.
  for (const s of [-1, 1]) {
    const bays = s > 0 ? [0, 1, 2, 3, 5] : [0, 2]
    for (const i of bays) {
      const { block, prism, finial } = plane(end(origin + i * pitch))
      const toe = 9.55 * s
      const rise = i === 5 ? 3.17 : 5.68
      block(toe, floor + rise * 0.5, 0, 1.42, rise + 0.38, 1.18, 0.914)
      block(toe, floor + 0.51, 0, 1.91, 1.53, 1.5, 0.84)
      block(toe, floor + rise, 0, 1.774, 0.42, 1.56, 1.24)
      if (i === 5) continue
      finial(toe, floor + rise + 0.13, 0, 1.18, 3.15)
      const a = (t: number): Profile => [s * (9.21 - t * 3.94), 15.76 + 3.06 * Math.sqrt(t) + 0.44 * t]
      const b = (t: number): Profile => [s * (9.21 - t * 3.94), 16.97 + 3.66 * t]
      for (let k = 0; k < 5; k++) prism([a(k / 5), a((k + 1) / 5), b((k + 1) / 5), b(k / 5)], 0, 0.752, 1.18)
    }
  }

  // Rose window in the west gable. A warm remnant of glass survives
  // behind the tracery. The other windows are open to the far hillside.
  {
    const { block, glass, lancet, ring, link, prism } = plane(end(origin, -1))
    block(0, 11, 0, 10.14, 2.16, 1.25)
    for (const s of [-1, 1]) {
      block(s * 4.28, 17.61, 0, 1.54, 11.55, 1.23)
      lancet(1.73 * s, 12.01, 15.22, 1.351, 0.39, 0, 1.09)
      block(1.8 * s, 17.59, 0, 3.61, 0.69, 0.99)
      block(s * 3.652, 20.19, 0, 2.332, 5.67, 1.02)
      prism(
        [
          [s * 4.993, 22.81],
          [0, 22.81],
          [0, 27.31],
          [s * 0.89, 26.43],
        ],
        0,
        1.13,
        0.902,
      )
      link([5.748 * s, 22.47], [0, 27.69], 0, 0.379, 1.44, 1.191)
    }
    const y = 20.211
    windows.push({ center: [origin, y, 0], height: 1.63, strength: 0.91 })
    ring(0, y, 2.23, 0.42, 0.099, 1.071, 20)
    ring(0, y, 0.46, 0.124, 0.48, 0.38, 12)
    for (let i = 0; i < 12; i++) {
      const a = (i * turn) / 12
      const point = (angle: number, r: number): Profile => [r * Math.sin(angle), y + r * Math.cos(angle)]
      link(point(a, 0.46), point(a, 2.32), 0.483, 0.133, 0.372)
      glass(
        [point(a, 0.45), point(a, 2.26), point(a + turn / 12, 2.26), point(a + turn / 12, 0.45)],
        -0.21,
        i % 4 === 0 ? 0.31 : 0.89,
      )
    }
    block(0, 27.755, 0, 0.54, 0.585, 1.48)
  }

  // Only the western roof survives. Exposed rafters, an interrupted
  // ridge and displaced courses at the eaves lead into the open nave.
  {
    const { block, link } = plane(end(origin))
    const high = 27.44
    block(0, high, pitch * 0.574, 0.339, 0.324, pitch * 1.224, 0.517)
    for (const side of [-1, 1]) {
      for (let i = 0; i < 9; i++) {
        const broken = i === 2 || i === 5 || i === 7
        const length = pitch * (broken ? 0.94 : 1.07) + random() * 0.569
        const point = (t: number): Profile => [side * (5.57 - 5.62 * t), 22.653 + 4.822 * t]
        link(point(i / 9 - 0.013), point((i + 1) / 9), length * 0.5, 0.218, length, 0.403 + 0.14 * random())
      }
      for (const k of [1, 2]) {
        const reach = k === 1 ? 1 : 0.125 + 0.277 * random()
        link([side * 5.43, 22.481], [side * 5.43 * (1 - reach), 22.481 + reach * 4.89], pitch * k, 0.252, 0.29, 0.57)
      }
    }
  }

  // The church crossing rises above the broken choir. A two-stage
  // belfry with paired openings and a damaged crown, no conical roof.
  const tower = 12.4,
    half = 4.566
  const { block: body } = plane(face)
  body(tower, 14.52, 0, half * 2, 10.12, half * 2, 0.824)
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) {
      const x = tower + half * s,
        z = t * half
      const top = s === 1 && t === 1 ? 31.74 : 33.173
      body(x, (floor + top) * 0.5, z, 1.48, top - floor, 1.46, 0.955)
      body(x, top, z, 1.906, 0.425, 1.92, 1.01)
      for (const y of [13, 18, 24, 30]) body(x, y, z, 1.651, 0.296, 1.725, 1.071)
      if (top > 32) plane(front(z)).finial(x, top, 0, 1.16, s === 1 ? 2.23 : t === 1 ? 5.22 : 4.26)
    }
    for (const long of [false, true]) {
      const along = long ? tower : 0
      const { block, lancet, link } = plane(long ? front(half * s, s) : end(tower + half * s, s))
      for (const y of [19.49, 24.81, 30.92]) block(along, y, 0, 9.47, 0.491, 1.652, 1.138)
      block(along, 13.03, 0, 9.36, 0.297, 1.379, 0.871)
      for (const side of [-1, 1]) {
        const post = along + side * 3.19
        block(post, 14.69, 0.337, 0.684, 9.12, 0.781, 1.16)
        block(post, 12.26, 0.519, 0.977, 4.352, 0.931, 0.93)
        block(post, 14.46, 0.463, 1.136, 0.258, 1.142, 1.189)
        block(post, 18.725, 0.425, 0.807, 0.164, 0.914, 0.73)
        const slit = along + side
        block(slit, 16.39, 0.108, 0.363, 2.147, 0.277, 0.3)
        block(slit, 15.226, 0.187, 0.72, 0.189, 0.584, 1.06)
        link([slit - 0.318, 17.316], [slit, 17.753], 0.091, 0.172, 0.38, 1.14)
        link([slit + 0.318, 17.316], [slit, 17.753], 0.091, 0.172, 0.38, 1.14)
      }
      for (let j = 0; j < 2; j++) {
        const base = j ? 24.98 : 19.63,
          arch = j ? 28.52 : 22.43
        block(along, (base + arch) * 0.5, 0, 0.96, arch - base, 1.198)
        for (const side of [-1, 1]) {
          const x = along + side * 2.182
          const lit = long && s > 0 && j === 0 ? 0.84 + side * 0.12 : !long && s < 0 && j === 1 ? 0.68 : 0
          lancet(x, base, arch, 1.45, 0.318, 0.041, 1.176, 0)
          for (const t of [-1, 1]) lancet(x + 0.693 * t, base, arch - 0.08, 0.604, 0.117, 0.087, 0.38, lit, 4)
          block(x, arch + 2.221, 0, 3.55, 0.643, 1.031, 0.895)
          for (const t of [-1, 1]) block(x + t * 1.578, arch + 1.02, 0, 0.564, 2.15, 0.941, 0.92)
        }
      }
      for (const side of [-1, 1]) {
        const x = along + side * 3.91
        block(x, 25.82, 0.851, 0.385, 13.117, 0.392, 1.08)
        for (const y of [19.49, 24.81, 30.92]) block(x, y, 0.885, 0.683, 0.286, 0.581, 1.23)
        // The paired lancets have an outer moulding, stone string
        // course and two corner pinnacles on the sheltered face.
        const peak = along + side * 2.182
        for (const slope of [-1, 1]) {
          link([peak + slope * 1.69, 28.693], [peak, 31.347], 0.654, 0.157, 0.35, 1.207)
          block(peak + slope * 1.681, 26.82, 0.673, 0.161, 3.852, 0.314, 1.06)
        }
      }
      for (let i = -3; i <= 3; i++) {
        const x = along + i * 1.17
        const h = random() > 0.23 ? 0.76 + 0.741 * random() : 0.333
        block(x, 31.114 + 0.5 * h, 0, 1.181, h, 0.973, 0.962)
        if (h > 0.81) block(x, 31.134 + h, 0.054, 1.25, 0.225, 1.057, 1.113)
      }
    }
  }

  // Interlocked rock shelves descend to the valley floor. The ridge
  // under the foundations is closed even when viewed from above.
  body(0, 8.62, 0, 39.8, 3.041, 16.57, 0.733)
  // A connected escarpment. Each stratum crosses the whole headland.
  // Vertical fault lines persist from one bed to the next, but the
  // local inclination changes, especially at the two eroded shoulders.
  const shelves = [
    [-23, 35.8, 19.7],
    [-4, 34.91, 19.2],
    [0.27, 33.53, 18.72],
    [1.49, 33.75, 17.8],
    [2.13, 32.9, 17.7],
    [3.78, 31.41, 17.06],
    [4.11, 31.76, 16.98],
    [4.77, 30.31, 16.73],
    [5.82, 29.6, 16.13],
    [6.69, 29.972, 15.61],
    [7.57, 28.7, 15.063],
    [8.416, 28.848, 15.11],
    [9.133, 27.49, 14.87],
    [9.778, 26.7, 14.27],
    [10.33, 25.91, 13.65],
  ]
  const n = 167,
    bottom = positions.length / 3
  const ledges: Point[][] = []
  const scars = rng(0xab1924)
  for (const [i, [y, rx, rz]] of shelves.entries()) {
    const ring: Point[] = []
    for (let j = 0; j < n; j++) {
      const a = (turn * (j + 0.16 * Math.sin(y * 0.73 + j * 4.11))) / n
      const x = Math.sin(a),
        z = Math.cos(a)
      const shape = (Math.abs(x) ** 2.79 + Math.abs(z) ** 2.79) ** (-1 / 2.79)
      const top = i === shelves.length - 1
      const slip = 0.24 * Math.sin(y * 0.96 + a)
      const fracture =
        0.038 * Math.cos(11 * a + slip) + 0.028 * Math.sin(18 * a - 0.039 * y) + 0.016 * Math.cos(35 * a + 0.14 * y)
      const scale = shape * (1 + (top ? 0.32 : 1) * (fracture + 0.032 * (scars() - 0.5)))
      const lift = 0.37 * Math.sin(7 * a) + 0.156 * Math.sin(23 * a + 0.33 * y) + 0.18 * (scars() - 0.5)
      ring.push([x * rx * scale, y + lift * (top ? 0.18 : 1), z * rz * scale])
    }
    ledges.push(ring)
  }
  for (let i = 0; i < ledges.length; i++) {
    const ring = ledges[i]
    for (let j = 0; j < n; j++) {
      const p = ring[j],
        l = ring[(n + j - 1) % n],
        r = ring[(j + 1) % n]
      const down = (ledges[i - 1] ?? ring)[j],
        high = (ledges[i + 1] ?? ring)[j]
      const tx = r[0] - l[0],
        ty = r[1] - l[1],
        tz = r[2] - l[2]
      const ux = high[0] - down[0],
        uy = high[1] - down[1],
        uz = high[2] - down[2]
      const nx = ty * uz - tz * uy,
        ny = tz * ux - tx * uz,
        nz = tx * uy - ty * ux
      const length = Math.hypot(nx, ny, nz)
      positions.push(...p)
      normals.push(nx / length, ny / length, nz / length)
      // The first channel stores soft contact under the saplings.
      uvs.push(1, i / (ledges.length - 1))
      const weight = i === ledges.length - 1 ? 0 : i === ledges.length - 2 ? 0.41 : 1
      surface.push(0.94 + 0.16 * scars(), -1, weight)
      if (i) {
        const a = bottom + i * n + j,
          b = bottom + i * n + ((j + 1) % n)
        indices.push(a - n, b - n, b, a - n, b, a)
      }
    }
  }
  const middle = positions.length / 3
  positions.push(0, 10.1, 0)
  normals.push(0, 1, 0)
  uvs.push(1, 1)
  surface.push(0.93, -1, 0)
  for (let j = 0; j < n; j++) indices.push(middle, middle - n + j, middle - n + ((j + 1) % n))

  // Young spruces root in pockets of soil on the outer ledges. Use
  // the same atlas as the three distant ridges. Their growth follows
  // the slope, leaving the lancet windows and the broken roof clear.
  for (let grove = 0; grove < 5; grove++) {
    const origin = [0.054, 0.137, 0.252, 0.761, 0.896][grove]
    const count = grove === 0 ? 4 : 7
    for (let j = 0; j < count; j++) {
      const t = origin + 0.029 * (scars() - 0.5) + 0.009 * (j - count * 0.5)
      const h = 6 + Math.floor(scars() * 7)
      const r = Math.round(t * n)
      const root = ledges[h][r]
      const tall = 2.61 + scars() * (grove === 0 ? 2.27 : 4.23)
      const width = tall * (0.52 + 0.26 * scars())
      const species = Math.floor(scars() * 16)
      // Orient the folds towards the head of the valley. The trees
      // never follow the camera or turn edge-on along the main aisle.
      const angle = -0.48 + 0.81 * (scars() - 0.5)
      const sn = Math.sin(angle),
        cs = Math.cos(angle)
      const brightness = 0.72 + 0.29 * scars()
      for (let k = h - 3; k <= Math.min(ledges.length - 1, h + 2); k++) {
        for (let q = r - 2; q <= r + 2; q++) {
          const j = (q + n) % n
          const p = ledges[k][j]
          const d2 = (p[0] - root[0]) ** 2 + (p[1] - root[1]) ** 2 + (p[2] - root[2]) ** 2
          const index = (bottom + k * n + j) * 2
          uvs[index] = Math.min(uvs[index], 1 - 0.46 * Math.exp((-2.3 * d2) / (width * width)))
        }
      }
      for (let row = 0; row < 4; row++) {
        const v = row / 3
        for (let col = 0; col < 3; col++) {
          const u = (col - 1) * 0.49
          const depth = (0.13 - 0.21 * u * u) * (1 - v)
          const offset = width * u + 0.27 * Math.sin(v * 4.2 + j)
          positions.push(
            root[0] * 0.98 + cs * offset + sn * depth,
            root[1] - 0.68 + tall * v,
            root[2] * 0.98 - sn * offset + cs * depth,
          )
          normals.push(sn, 0.0, cs)
          surface.push(brightness, -2, v)
          uvs.push(((species % 8) + 0.5 + u) / 8, ((species >> 3) + v) / 2)
          if (row && col) {
            const k = positions.length / 3 - 1
            indices.push(k - 4, k - 3, k - 1, k - 1, k - 3, k)
          }
        }
      }
    }
  }
  // A breached retaining wall ties the lower belfry to the crag.
  // The staggered top follows the rubble left at each buttress.
  for (let side = 0; side < 2; side++) {
    const { block } = plane(front(side ? -10.92 : 11.26))
    for (let i = 0; i < 21; i++) {
      const x = (i - 10) * 1.873
      const height = 0.28 + 1.31 * scars() ** 2 + 0.32 * Math.cos(i * 0.81)
      block(x, 10.27 + 0.5 * height, 0, 1.857, 0.84 + height, 1.18, 0.832)
      if (height > 0.81) block(x, 10.747 + height, 0.03, 1.956, 0.256, 1.366, 1.127)
      else if (scars() > 0.44) block(x + 0.37, 10.741 + height, 0.15, 0.902, 0.481, 0.967, 0.991)
    }
  }
  // Bin by the footprint of each window before baking the warm light
  // on its stone reveals. Most vertices are nowhere near a lit opening.
  const emitters: Array<typeof windows> = []
  const cell = (x: number) => Math.floor(x * 0.5)
  for (const window of windows) {
    const [x, , z] = window.center
    for (let i = cell(x - 2.24); i <= cell(x + 2.24); i++) {
      for (let j = cell(z - 2.24); j <= cell(z + 2.24); j++) {
        const key = i + 16 + 32 * (j + 8)
        const bin = (emitters[key] ??= [])
        bin.push(window)
      }
    }
  }
  for (let k = 0; k < positions.length; k += 3) {
    const x = positions[k],
      z = positions[k + 2]
    if (surface[k + 1] === 0 && positions[k + 1] > 10) {
      // Precompute short-range spill onto the jambs of the actual
      // lit openings. The moving weather can change the reflected
      // amount without searching all the windows in each fragment.
      let flame = 0
      const set = emitters[cell(x) + 16 + 32 * (cell(z) + 8)]
      if (set)
        for (let j = 0; j < set.length; j++) {
          const w = set[j]
          const dx = x - w.center[0],
            dz = z - w.center[2]
          if (dx * dx + dz * dz > 5) continue
          const dy = Math.max(0, Math.abs(positions[k + 1] - w.center[1]) - w.height)
          const fall = 1 - (dx * dx + dz * dz + dy * dy) / 5
          if (fall > 0) flame = Math.max(flame, w.strength * fall * fall)
        }
      surface[k + 2] = flame
    }
    positions[k + 1] += 5.27
  }
  if (positions.length / 3 > 65535) throw Error('Abbey exceeds 16-bit vertex range')
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
    surface: new Float32Array(surface),
  }
}

// Keep only immutable CPU data between matches. Each scene gets its own
// transformed vertices and Babylon resources, including replay cameras.
let model: ReturnType<typeof buildAbbey> | undefined
export function abbeyGeometry(yaw: number) {
  model ??= buildAbbey()
  const positions = model.positions.slice(),
    normals = model.normals.slice()
  // Orient the promontory from the level's entrance. All four rotations
  // leave the church on the player's right, away from the main castle.
  const sx = Math.sin(yaw),
    sz = Math.cos(yaw),
    c = Math.cos(0.486),
    s = Math.sin(0.486)
  const ux = sx * c + sz * s,
    uz = sz * c - sx * s,
    vx = sx * s - sz * c,
    vz = sz * s + sx * c
  for (let k = 0; k < positions.length; k += 3) {
    const x = positions[k],
      z = positions[k + 2],
      a = normals[k],
      b = normals[k + 2]
    positions[k] = center + sz * 81 + sx * 9 + ux * x + vx * z
    positions[k + 2] = center - sx * 81 + sz * 9 + uz * x + vz * z
    normals[k] = ux * a + vx * b
    normals[k + 2] = uz * a + vz * b
  }
  return { ...model, positions, normals }
}

export function createAbbey(scene: Scene, yaw: number, clock: () => number) {
  const { positions, normals, uvs, indices, surface } = abbeyGeometry(yaw)
  const mesh = new Mesh('abbey over the pass', scene)
  const data = new VertexData()
  Object.assign(data, { positions, normals, uvs, indices })
  data.applyToMesh(mesh)
  mesh.setVerticesData('stone', surface, false, 3)
  mesh.freezeWorldMatrix()
  mesh.applyFog = false
  mesh.isPickable = false
  const material = new ShaderMaterial(
    'abbey limestone and glass',
    scene,
    {
      vertexSource: `
      precision highp float;
      attribute vec3 position, normal;
      attribute vec2 uv;
      attribute vec3 stone;
      uniform mat4 viewProjection;
      uniform vec3 cameraPosition,moon,haze;
      uniform vec4 storm;
      uniform vec2 climate;
      uniform vec2 wind;
      uniform sampler2D slab;
      uniform float seconds;
      ${spectrum}
      varying vec4 light, air;
      varying vec2 cut;
      varying vec3 face, site;
      void main(){
        vec3 world=position;
        if(stone.y< -1.5){
          float sway=.56+.32*sin(.36*world.x+.51*world.z+seconds*1.36);
          world.xz+=wind*sway*stone.z*stone.z*.084;
        }else if(stone.y<-.5){
          vec3 q=world/6.8;
          q.y+=.119*q.x-.071*q.z;
          vec3 w=normal*normal;
          float lift=dot(w,vec3(textureLod(slab,q.zy,4.).a,textureLod(slab,q.xz+.41,4.).a,textureLod(slab,q.xy+.57,4.).a));
          world+=normal*((lift-.6)*1.48*stone.z);
        }
        vec3 ray=world-cameraPosition;
        float path=length(ray);
        vec3 n=stone.y>=0. && dot(normal,ray)>0.?-normal:normal;
        float height=smoothstep(11.,36.,position.y);
        float open=clamp(.53+.31*n.y+.27*height,.21,1.);
        float sun=max(0.,dot(n,moon));
        float weather=storm.w*max(0.,dot(n,storm.xyz));
        float facing=pow(max(0.,dot(normalize(ray),moon)),12.);
        vec3 fill=sqrt(skySpectrum()), key=sqrt(moonSpectrum());
        vec3 nocturne=vec3(.163,.203,.269)*open*fill;
        nocturne+=vec3(.367,.421,.556)*sun*(.39+.61*open)*climate.x*key;
        // Nearby panes and the light on their stone reveals share one
        // slow draught, with a smaller fluctuation per bank of lamps.
        float fire=1.;
        if(stone.y>=0. && (stone.z>.0 || stone.y>.0)){
          float phase=dot(position.xz,vec2(.411,.273))+position.y*.103;
          fire+=.045*sin(seconds*4.86+phase)+.023*sin(seconds*10.47-1.19*phase);
          fire+=.039*sin(1.97*seconds+.81*sin(seconds*2.35)+phase*.71);
        }
        // Keep the lamps, their spill on the reveals and lightning
        // independent of the lunar spectrum.
        if(stone.y>=0.)nocturne+=vec3(.418,.184,.059)*stone.z*(.83+.17*climate.y)*fire;
        nocturne+=storm.w*vec3(.099,.147,.21)*open+weather*vec3(.18,.23,.32);
        light=vec4(nocturne*stone.x,stone.y*fire);
        float transmission=exp2(-path*(.0091+.0042*(1.-height)+.0017*climate.y));
        air=vec4(haze*(.79*fill+.29*facing*key+.265*storm.w),transmission);
        cut=uv;
        site=world;
        face=n;
        gl_Position=viewProjection*vec4(world,1.);
      }`,
      fragmentSource: `
      precision highp float;
uniform vec2 exposureGain;
      uniform sampler2D quarry,slab,needles;
      varying vec4 light,air;
      varying vec2 cut;
      varying vec3 face, site;
      uniform vec3 moon;
      uniform vec2 climate;
      uniform vec4 storm;
      ${spectrum}
      // Triplanar coverage ties the exposed bedding planes together
      // across both the large promontory and its eroded shoulders.
      vec3 crag(){
        vec3 n=normalize(face);
        vec3 q=site/6.8;
        q.y+=.119*q.x-.071*q.z;
        vec3 weights=abs(n);
        weights*=weights;
        weights/=max(.001,weights.x+weights.y+weights.z);
        vec4 a=texture2D(slab,q.zy);
        vec4 b=texture2D(slab,q.xz+.41);
        vec4 c=texture2D(slab,q.xy+.57);
        vec4 rock=a*weights.x+b*weights.y+c*weights.z;
        vec3 slope=vec3(0.,a.g-.5,a.r-.5)*weights.x;
        slope+=vec3(b.r-.5,0.,b.g-.5)*weights.y;
        slope+=vec3(c.r-.5,c.g-.5,0.)*weights.z;
        vec3 normal=normalize(n+2.41*(slope-n*dot(slope,n)));
        float up=clamp(normal.y*.5+.5,0.,1.);
        float cavities=smoothstep(.37,.87,rock.a);
        float shadow=clamp(2.66*rock.b-.04,.24,1.49)*(.51+.49*cavities);
        float edge=clamp(dot(moon,normal),0.,1.);
        vec3 sky=vec3(.154,.204,.263)*(.31+.78*up)*sqrt(skySpectrum());
        sky+=vec3(.191,.244,.322)*edge*climate.x*sqrt(moonSpectrum());
        sky+=vec3(.12,.17,.221)*storm.w*(.31+max(.0,dot(normal,storm.xyz)));
        float moisture=climate.y*(.88-.38*up);
        float moss=smoothstep(.42,.89,up)*smoothstep(.02,.49,.63-rock.a+rock.b*.58);
        return mix(light.rgb*.54,sky*shadow,.76)*mix(vec3(1.),vec3(.59,.84,.67),moss)*(1.-.11*moisture);
      }
      void main(){
        vec3 color;
        if(light.w>.001){
          // Broken lead cames and alternating amber panes. Antialias
          // the miniature pattern away when the mullions are subpixel.
          vec2 q=vec2(cut.x+.61*cut.y,cut.x-.61*cut.y)*1.91;
          vec2 gap=abs(fract(q)-.5);
          float footprint=max(fwidth(q.x),fwidth(q.y));
          float line=smoothstep(.027,.12,min(gap.x,gap.y));
          float clear=mix(line,.78,smoothstep(.14,.69,footprint));
          float tint=mix(fract(dot(floor(q),vec2(.374,.667))),.56,smoothstep(.4,1.3,footprint));
          float pane=.94+.14*sin(2.34*cut.y+.79*cut.x)+.061*cos(5.27*cut.x);
          color=mix(vec3(1.337,.387,.107),vec3(2.098,1.316,.341),tint)*(.39+.61*clear)*light.w*pane;
        }else if(light.w< -1.5){
          vec4 needlesAt=texture2D(needles,cut);
          if(needlesAt.a<.39)discard;
          float sprig=clamp((needlesAt.g+.3*needlesAt.b)/max(.55,needlesAt.a),.07,1.);
          color=mix(vec3(.018,.045,.058),vec3(.067,.124,.151),sprig)*sqrt(skySpectrum());
          color+=light.rgb*(.06+.16*sprig);
        }else if(light.w<-.5){
          color=crag()*cut.x;
        }else{
          vec2 tile=cut*vec2(.228,.456);
          vec4 grain=texture2D(quarry,tile);
          float value=clamp(.24+grain.g*2.23,.52,1.27);
          color=light.rgb*value*(.66+.34*grain.a);
        }
        gl_FragColor=vec4(mix(air.rgb,color,air.w)*exposureGain.y,1.);
      }`,
    },
    {
      attributes: ['position', 'normal', 'uv', 'stone'],
      uniforms: ['viewProjection', 'cameraPosition', 'moon', 'haze', 'storm', 'climate', 'seconds', 'wind'],
      samplers: ['quarry', 'slab', 'needles'],
    },
  )
  material.setTexture(
    'quarry',
    new Texture(media('/art/quarry-stone.webp'), scene, false, true, Texture.TRILINEAR_SAMPLINGMODE),
  )
  material.setTexture(
    'slab',
    new Texture(media('/art/cliff.webp'), scene, false, true, Texture.TRILINEAR_SAMPLINGMODE),
  )
  material.setTexture(
    'needles',
    new Texture(media('/art/spruce.webp'), scene, false, true, Texture.TRILINEAR_SAMPLINGMODE),
  )
  material.setVector3('moon', moonDirection(yaw))
  material.setVector4('lunarShadow', lunarShadow(scene))
  material.setVector2('exposureGain',meterFor(scene).gain)
  material.setColor3('haze', scene.fogColor)
  const storm = [0, 0.34, 0.94, 0],
    climate = [1, 0],
    breeze = [0, 0]
  material.setArray4('storm', storm)
  material.setArray2('climate', climate)
  material.setArray2('wind', breeze)
  scene.onBeforeRenderObservable.add(() => {
    const t = clock()
    material.setFloat('seconds', t)
    const weather = weatherAt(t)
    const wind = windAt(t)
    breeze[0] = wind.x
    breeze[1] = wind.z
    climate[0] = weather.moon
    climate[1] = weather.rain
    const bolt = weather.flash > 0 ? lightning.find((b) => b.time <= t && t < b.time + 1.4) : undefined
    storm[0] = 0.94 * Math.sin(bolt?.yaw ?? 0)
    storm[2] = 0.94 * Math.cos(bolt?.yaw ?? 0)
    storm[3] = weather.flash
  })
  material.backFaceCulling = false
  mesh.material = material
}
