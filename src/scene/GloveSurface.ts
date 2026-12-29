import { clamp } from '../core/math'
import type { Vec3 } from '../core/types'
import type { HandPattern } from './ViewHands'

// Uniform sampling in the rest frame of the glove. Millimetres of clearance
// around the string matter here, not the player's scale or distance to the wall.
const spacing = 0.00322
const local = (v: number) => v * spacing
const smooth = (v: number) => {
  const t = clamp(v, 0, 1)
  return t * t * (3 - 2 * t)
}

interface Segment {
  a: Vec3
  d: Vec3
  length: number
  start: number
}

interface BonePath {
  digit: number
  rows: { p: Vec3; width: number; depth: number }[]
}

export interface GloveInput {
  draw: boolean
  paths: BonePath[]
}

// Send only plain numeric, origin-relative controls. The worker never imports
// Babylon or has to reconstruct Vector3 instances from structured clones.
export function gloveInput(pattern: HandPattern, origin: Vec3): GloveInput {
  const paths: BonePath[] = []
  for (const { profile, rings, owner } of pattern.pieces) {
    if (profile !== 'arm' && profile !== 'palm' && profile !== 'finger') continue
    // Close the wrist under the bracer, not on the visible dorsum of the hand.
    const band = profile === 'arm' ? rings.slice(0, 4) : rings
    const scale = profile === 'arm' ? 0.79 : 1
    const rows = band.map(({ p, width, depth }) => ({
      p: { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z },
      width: width * scale,
      depth: depth * scale,
    }))
    paths.push({ rows, digit: profile === 'finger' ? owner : -1 })
  }
  return { draw: pattern.draw, paths }
}

function smoothUnion(a: number, b: number, blend: number) {
  const h = Math.max(0, blend - Math.abs(a - b))
  return Math.min(a, b) - (0.25 * h * h) / blend
}

// Rasterize a tapered bone only in its local bounding box. Separate fields
// let the finger roots fuse softly into the palm without melting the fingers
// into a mitten. Only the finished indexed skin survives construction.
class Volume {
  readonly width = 64
  readonly plane = this.width * 62
  readonly height = 68
  readonly field = new Float32Array(this.plane * this.height).fill(0.04)
  readonly finger = new Float32Array(this.field.length).fill(0.04)
  readonly bone = new Uint16Array(this.field.length)
  readonly segments: Segment[] = []
  readonly min: Vec3

  constructor(
    readonly draw: boolean,
    paths: BonePath[],
  ) {
    this.min = draw ? { x: -0.045, y: -0.12, z: -0.16 } : { x: -0.142, y: -0.105, z: -0.135 }
    for (const path of paths) this.trace(path)
    for (let i = 0; i < this.field.length; i++) {
      const palm = this.field[i],
        digit = this.finger[i]
      if (palm > 0.013 && digit > 0.013) continue
      const p = this.point(i)
      // Blend across the metacarpals, preserving the channels for the
      // shaft, the leather-wrapped grip and the swept line of the string.
      let d = smoothUnion(palm, digit, draw ? 0.0045 : 0.006)
      if (draw) {
        const h = Math.abs(p.y)
        // The four knuckles fan out from the narrower wrist. Raise each
        // tendon on the back of the glove, fading before the thumb web.
        if (p.z < -0.05 && p.x > 0.038) {
          const across = p.y + (p.x - 0.06) * 0.31
          const offset = Math.min(
            Math.abs(across - 0.008),
            Math.abs(across + 0.012),
            Math.abs(across + 0.031),
            Math.abs(across + 0.049),
          )
          const weight =
            smooth((p.x - 0.038) / 0.017) * smooth((0.092 - p.x) / 0.021) * smooth((-0.05 - p.z) / 0.014)
          d += weight * (0.0017 - 0.0044 * smooth(1 - offset / 0.009))
        }
        // A narrow slot between the two lowest pairs of fingers lets
        // the middle and ring fingers slide independently off the string.
        const gap = Math.min(Math.abs(p.y + 0.0265), Math.abs(p.y + 0.0465))
        d = Math.max(d, 0.00195 - gap - Math.max(0, -0.047 - p.z, p.x - 0.047))
        const channel = Math.hypot(p.x + h * 0.045, Math.max(0, -p.z, p.z - 0.87 * h))
        d = Math.max(d, 0.00292 - channel, 0.0064 - Math.hypot(p.x, p.y))
      } else {
        // The separators follow the helical wrap of the fingers. Keep a
        // narrow channel even where two bent knuckles almost touch, then
        // end each channel before the palm itself.
        const lift = clamp(0.245 * p.z - 0.0034, -0.006, 0.005)
        const y = p.y - lift
        // The index opens onto the shelf. The middle two fingers press
        // together and the shorter little finger fans in near its pad.
        const curl = smooth((.024 - p.z) / .039)
        const gap = Math.max(
          .00205 - Math.abs(y - .0185 + .0006 * curl),
          .00168 - Math.abs(y + .002 - .00055 * curl),
          .00181 - Math.abs(y + .021 - .0013 * curl),
        )
        d = Math.max(d, gap - Math.max(0, -0.025 - p.x))
        const web = Math.abs(p.y - 0.037 - 0.09 * p.z)
        d = Math.max(d, 0.00194 - web - Math.max(0, 0.013 - p.x))
        d = Math.max(d, 0.0227 - Math.hypot(p.x, p.z))
      }
      this.field[i] = d
    }
  }

  point(i: number) {
    return {
      x: this.min.x + local(i % this.width),
      y: this.min.y + local(Math.floor((i % this.plane) / this.width)),
      z: this.min.z + local(Math.floor(i / this.plane)),
    }
  }

  private trace({ rows, digit }: BonePath) {
    let arc = 0
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1].p,
        b = rows[i].p
      const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }
      const length = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z)
      if (length < 1e-7) continue
      const r = rows[i - 1].width,
        dr = rows[i].width - r
      const depthScale = (r + rows[i].width) / (rows[i - 1].depth + rows[i].depth)
      const sy = digit < 0 ? 1.7 : this.draw ? 1.195 : 1.16
      const target = digit < 0 ? this.field : this.finger
      const denom = 1 / (d.x * d.x + d.y * d.y * sy * sy + d.z * d.z * depthScale * depthScale)
      const pad = Math.max(r, rows[i].width, rows[i - 1].depth, rows[i].depth) + 0.013
      const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - pad - this.min.x) / spacing))
      const y0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - pad - this.min.y) / spacing))
      const z0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - pad - this.min.z) / spacing))
      const x1 = Math.min(this.width, Math.ceil((Math.max(a.x, b.x) + pad - this.min.x) / spacing))
      const y1 = Math.min(
        this.plane / this.width,
        Math.ceil((Math.max(a.y, b.y) + pad - this.min.y) / spacing),
      )
      const z1 = Math.min(this.height, Math.ceil((Math.max(a.z, b.z) + pad - this.min.z) / spacing))
      if (digit >= 0) this.segments.push({ a, d, length, start: arc })
      for (let k = z0; k < z1; k++) {
        const z = local(k) + this.min.z - a.z
        for (let j = y0; j < y1; j++) {
          const y = local(j) + this.min.y - a.y
          const dyz = d.y * y * sy * sy + d.z * z * depthScale * depthScale
          let idx = this.plane * k + this.width * j + x0
          for (let h = x0; h < x1; h++, idx++) {
            const x = local(h) + this.min.x - a.x
            const t = clamp((d.x * x + dyz) * denom, 0, 1)
            const dx = x - d.x * t,
              dy = (y - d.y * t) * sy,
              dz = (z - d.z * t) * depthScale
            // Broad pads, with softer square shoulders under the glove.
            const lateral = dx * dx + dz * dz
            const axial = dy * dy
            const square = lateral + axial
            const flat = digit < 0 ? 0 : (0.45 * axial * lateral) / Math.max(1e-10, square)
            const dist = Math.sqrt(square - flat) - r - dr * t
            if (dist >= target[idx]) continue
            target[idx] = dist
            if (digit >= 0) this.bone[idx] = this.segments.length
          }
        }
      }
      arc += length
    }
  }

  sample(x: number, y: number, z: number) {
    const u = (x - this.min.x) / spacing,
      v = (y - this.min.y) / spacing,
      w = (z - this.min.z) / spacing
    const i = Math.floor(u),
      j = Math.floor(v),
      k = Math.floor(w)
    if (
      i < 0 ||
      i >= this.width - 1 ||
      j < 0 ||
      j >= this.plane / this.width - 1 ||
      k < 0 ||
      k >= this.height - 1
    )
      return 0.04
    const index = i + j * this.width + k * this.plane
    const a = u - i,
      b = v - j,
      c = w - k,
      t = this.field,
      s = this.width
    const lo =
      ((1 - a) * t[index] + a * t[index + 1]) * (1 - b) + ((1 - a) * t[index + s] + a * t[index + s + 1]) * b
    const next = index + this.plane
    const hi =
      ((1 - a) * t[next] + a * t[next + 1]) * (1 - b) + ((1 - a) * t[next + s] + a * t[next + s + 1]) * b
    return (1 - c) * lo + c * hi
  }
}

export interface Glove {
  positions: Float32Array
  indices: Uint32Array
  normals: Float32Array
  pressure: Float32Array
  loadedNormals: Float32Array
  uv: Float32Array
  // Per vertex: accessibility, weight of the finger material, release flex.
  traits: Float32Array
}

// The handle and serving are fixed. Curl the outer knuckles toward the
// wrist while the opposing heel compresses into the grip. Taper the
// displacement to zero before the cuff and inside the contact cylinder.
function loadSkin(p: Float32Array, n: Float32Array, draw: boolean) {
  const pressure = new Float32Array(p.length)
  const loadedNormals = n.slice()
  const start = draw ? .006 : .024
  for (let k = 0; k < p.length; k += 3) {
    const palm = !draw && p[k] < 0
    const sign = palm ? -1 : 1
    const x = p[k] * sign
    if (x <= start || x >= .071) continue
    const span = draw ? .023 : palm ? .026 : .019
    const a = clamp((x - start) / span, 0, 1),
      b = clamp((.071 - x) / .028, 0, 1)
    const up = a * a * (3 - 2 * a),
      down = b * b * (3 - 2 * b)
    const w = up * down
    const gradient = sign * ((6 * a * (1 - a)) / span * down - (6 * b * (1 - b)) / .028 * up)
    // The little finger wraps farther than the index. The heel responds
    // in the opposite direction, keeping the grip seated in the palm.
    const squeeze = draw ? .066 : palm ? .03 : .057
    const curl = draw ? .038 : palm ? -.012 : .052
    const bendX = draw ? -.0021 : palm ? .00165 : -.0023
    const bendY = ((draw ? -.012 : 0) - p[k+1]) * squeeze
    const bendZ = (draw ? -.0028 : palm ? .00165 : -.0035) + curl * p[k+1]
    pressure[k] = w * bendX
    pressure[k+1] = w * bendY
    pressure[k+2] = w * bendZ
    // Inverse transpose of the local position Jacobian.
    const nz = n[k+2]
    const ny = (n[k+1] - w * curl * nz) / (1 - w * squeeze)
    const nx = (n[k] - gradient * (ny * bendY + nz * bendZ)) / (1 + gradient * bendX)
    const inverse = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    loadedNormals[k] = nx * inverse
    loadedNormals[k+1] = ny * inverse
    loadedNormals[k+2] = nz * inverse
  }
  return { pressure, loadedNormals }
}

// Six consistent tetrahedra around the cell diagonal give the same cut on
// either side of every cell face. Each lattice edge creates one vertex.
function extract(volume: Volume) {
  const { width: w, plane: s, field: f } = volume
  const edgeTypes = new Uint8Array(s + w + 2)
  ;[1, w, w + 1, s, s + 1, s + w, s + w + 1].forEach((step, i) => {
    edgeTypes[step] = i
  })
  const ids = new Uint32Array(f.length * 7)
  const p: number[] = [],
    indices: number[] = [],
    closest: number[] = []
  const edge = (a: number, b: number) => {
    const key = Math.min(a, b) * 7 + edgeTypes[Math.abs(b - a)]
    if (ids[key]) return ids[key] - 1
    const t = clamp(f[a] / (f[a] - f[b]), 0.025, 0.975)
    const v = volume.point(a),
      u = volume.point(b)
    const index = p.length / 3
    p.push(v.x + t * (u.x - v.x), v.y + t * (u.y - v.y), v.z + t * (u.z - v.z))
    closest.push(volume.finger[a] < volume.finger[b] ? a : b)
    ids[key] = index + 1
    return index
  }
  const inside = new Int32Array(4),
    outside = new Int32Array(4)
  const cut = (a: number, b: number, c: number, d: number) => {
    let n = 0,
      m = 0
    if (f[a] < 0) inside[n++] = a
    else outside[m++] = a
    if (f[b] < 0) inside[n++] = b
    else outside[m++] = b
    if (f[c] < 0) inside[n++] = c
    else outside[m++] = c
    if (f[d] < 0) inside[n++] = d
    else outside[m++] = d
    if (!n || !m) return
    const i = inside[0],
      j = outside[0]
    const x = edge(i, j),
      y = n === 1 ? edge(i, outside[1]) : edge(inside[1], j)
    const z = n === 2 ? edge(inside[1], outside[1]) : n === 1 ? edge(i, outside[2]) : edge(inside[2], j)
    const ux = p[3 * y] - p[3 * x],
      uy = p[3 * y + 1] - p[3 * x + 1],
      uz = p[3 * y + 2] - p[3 * x + 2]
    const vx = p[3 * z] - p[3 * x],
      vy = p[3 * z + 1] - p[3 * x + 1],
      vz = p[3 * z + 2] - p[3 * x + 2]
    // Babylon uses left-handed winding. Orient the face across the signed edge.
    const flip =
      (uy * vz - uz * vy) * ((j % w) - (i % w)) +
        (uz * vx - ux * vz) * (Math.floor((j % s) / w) - Math.floor((i % s) / w)) +
        (ux * vy - uy * vx) * (Math.floor(j / s) - Math.floor(i / s)) >
      0
    if (flip) indices.push(x, z, y)
    else indices.push(x, y, z)
    if (n === 2) {
      const q = edge(i, outside[1])
      if (flip) indices.push(x, q, z)
      else indices.push(x, z, q)
    }
  }
  const around = [1, 1 + w, w, w + s, s, s + 1, 1]
  for (let z = 0; z < volume.height - 1; z++)
    for (let y = 0; y < s / w - 1; y++) {
      let i = z * s + y * w
      for (let x = 0; x < w - 1; x++, i++) {
        const end = i + s + w + 1
        const same = f[i] < 0
        if (
          f[i + 1] < 0 === same &&
          f[i + w] < 0 === same &&
          f[i + w + 1] < 0 === same &&
          f[i + s] < 0 === same &&
          f[i + s + 1] < 0 === same &&
          f[i + s + w] < 0 === same &&
          f[end] < 0 === same
        )
          continue
        for (let j = 0; j < 6; j++) cut(i, end, i + around[j], i + around[j + 1])
      }
    }
  return { positions: Float32Array.from(p), indices: Uint32Array.from(indices), closest }
}

function finish(volume: Volume): Glove {
  const { positions: p, indices, closest } = extract(volume)
  const normals = new Float32Array(p.length),
    uv = new Float32Array(closest.length * 2)
  const traits = new Float32Array(p.length)
  for (let i = 0; i < closest.length; i++) {
    const k = i * 3,
      x = p[k],
      y = p[k + 1],
      z = p[k + 2]
    const step = spacing * 0.83
    const dx = volume.sample(x + step, y, z) - volume.sample(x - step, y, z)
    const dy = volume.sample(x, y + step, z) - volume.sample(x, y - step, z)
    const dz = volume.sample(x, y, z + step) - volume.sample(x, y, z - step)
    const inverse = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz || 1)
    const nx = (normals[k] = dx * inverse),
      ny = (normals[k + 1] = dy * inverse),
      nz = (normals[k + 2] = dz * inverse)
    // A surface exposed to open air gains roughly one metre of clearance
    // per metre along its normal. Finger webs hit another pad much sooner.
    let dark = 0
    for (const distance of [0.004, 0.009, 0.015]) {
      const qx = x + distance * nx,
        qy = y + distance * ny,
        qz = z + distance * nz
      const air = volume.sample(qx, qy, qz)
      const obstacle = volume.draw ? air : Math.min(air, Math.sqrt(qx * qx + qz * qz) - 0.023)
      dark += clamp(1 - obstacle / distance, 0, 1)
    }
    // A shallow gap can face open air while its sides are pressed against
    // the next finger. Sample six offsets around the normal, relative to
    // their expected clearance from a flat panel. No random tangent frame.
    const reach = 0.0085
    const aperture = 0.007
    const qx = x + reach * nx, qy = y + reach * ny, qz = z + reach * nz
    let side = 0
    for (let axis = 0; axis < 3; axis++) {
      const component = normals[k + axis]
      for (let sign = -1; sign <= 1; sign += 2) {
        const delta = aperture * sign
        const expected = reach + component * delta
        const clearance = volume.sample(
          axis === 0 ? qx + delta : qx,
          axis === 1 ? qy + delta : qy,
          axis === 2 ? qz + delta : qz,
        )
        side += clamp(1 - clearance / expected, 0, 1) * smooth(expected / reach)
      }
    }
    traits[k] = (1 - 0.24 * dark) * (1 - 0.086 * side)
    const nearest = closest[i],
      bone = volume.segments[volume.bone[nearest] - 1]
    if (!bone) continue
    const { a, d, length } = bone
    const t = clamp(((x - a.x) * d.x + (y - a.y) * d.y + (z - a.z) * d.z) / (length * length), 0, 1)
    const axial = bone.start + length * t
    const coverage = smooth((0.01 - volume.finger[nearest]) / 0.008) * smooth((axial - 0.005) / 0.023)
    uv[2 * i] = (y - a.y - t * d.y) * 10
    uv[2 * i + 1] = axial * 9
    traits[k + 1] = coverage
    if (volume.draw) {
      // Index clears the arrow shelf first. Leave the little finger
      // folded into the palm as the two lower hooks slip off the string.
      const fan = .19 + .57 * smooth((y + .064) / .041) + .24 * smooth((y + .023) / .033)
      traits[k + 2] = fan * smooth((z + .051) / .058) * smooth((.043 - x) / .042)
    }
  }
  return { positions: p, indices, normals, uv, traits, ...loadSkin(p, normals, volume.draw) }
}

export function gloveSurface({ draw, paths }: GloveInput) {
  return finish(new Volume(draw, paths))
}
