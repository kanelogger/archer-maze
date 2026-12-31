import { CELL, SIZE, WALL_HEIGHT as coping } from '../config/balance'
import type { Crossing, Face } from '../core/Courtyard'
import { distanceSq, forward, rng } from '../core/math'
import type { Maze, Rng, Vec2 } from '../core/types'
import type { Courses } from './Cloister'
import type { Lighting } from './Lighting'
import { castleBearing, moonDirection } from './Sky'

const pale = 0xd4cbc0
const slate = 0x828389
const dark = 0x4d535a
const oak = 0x4a3026
const rust = 0x653f31
const iron = 0x302c27

// Loose stone catches the first leaves. Favoured sites face the prevailing
// wind (+X), meet a return wall, or lie on the lip of an open square. Both
// the fixed rubble and the loose, interactive layer sample this same bend.
export function windrow(maze: Maze, f: Face, seed: number) {
  const key = seed ^ Math.imul(f.wall, 0xb2ad3) ^ Math.imul(f.cell, 0x932ca1)
  const random = rng(key)
  const nx = Math.round(Math.sin(f.yaw)),
    nz = Math.round(Math.cos(f.yaw))
  const tangent = nz - nx * SIZE
  const left = maze.walls[f.cell - tangent],
    right = maze.walls[f.cell + tangent]
  const corner = left || right
  const chance = 0.22 - 0.13 * nx + 0.19 * corner + (f.plaza >= 0 ? 0.38 : 0)
  if (random() > chance) return
  const side = left !== right ? right - left : random() < 0.5 + 0.23 * nz ? 1 : -1
  const u = side * (corner ? 1.31 + 0.37 * random() : 1.59 * random())
  const length = 0.82 + random() * 1.22
  const breadth = 0.22 + random() * 0.38
  return { key, u, side, length, breadth }
}

// Keep the moon and the distant spire visible from both starting
// heights. Test the angular width at the proposed silhouette, including
// the offset between the archer and the shoulder camera.
export function keepsVista(spawn: Lighting['spawn'], site: Vec2, radius: number, top: number) {
  const look = forward(spawn.yaw)
  const x = site.x - spawn.x + 3.88 * look.x - 0.86 * look.z
  const z = site.z - spawn.z + 3.88 * look.z + 0.86 * look.x
  const crosses = (axis: Vec2, slope: number, spread: number) => {
    const along = x * axis.x + z * axis.z
    return (
      along + radius > 0 &&
      2.22 + slope * (along - radius) < top &&
      Math.abs(x * axis.z - z * axis.x) < radius + 0.25 + spread * along
    )
  }
  return !crosses(moonDirection(spawn.yaw), 0.218, 0.099) && !crosses(forward(castleBearing(spawn.yaw)), 0.11, 0.127)
}

// Timber tie cut back to its mortise, blacksmith's strap and sheared
// fibres. The shortest remnants have rotted away. Limit the span to the
// shoulders so the line between the two halves always stays open.
export function tieBeam(
  shop: Courses,
  side: number,
  radius: number,
  spring: number,
  width: number,
  braced: boolean,
  random: Rng,
) {
  if (width < 0.32) return
  const { board, ironwork, rivet } = shop
  const y = spring + 0.13
  const tilt = braced ? 0 : (0.066 + 0.107 * random()) * side
  const u = (radius - width * 0.42) * side
  const timber = random() < 0.67 ? 0x4c3a32 : 0x594031
  board(u, y, 0, width, 0.17, 0.242, timber, tilt)
  for (let j = 0; j < 3; j++) {
    const length = 0.031 + random() * 0.169
    const end = (width + length) * 0.5 - 0.029
    const offset = (j - 1) * 0.048
    board(
      u - side * end,
      y + offset - side * tilt * end,
      0,
      length,
      0.053,
      0.219,
      j === 1 ? oak : 0x674730,
      tilt + side * (random() - 0.5) * 0.22,
    )
  }
  if (braced) {
    board((radius - 0.34) * side, spring - 0.124, 0, 0.73, 0.093, 0.127, 0x4f3827, -side * 0.63)
  }
  const x = u - width * 0.23 * side
  const h = y - tilt * width * side * 0.23
  ironwork(x, h, 0, 0.087, 0.195, 0.257, iron, tilt)
  for (const dir of [-1, 1]) rivet(x, h, dir * 0.127, 0.046, 0x976948)
}

// A hammered, darkened boss fitted into the keystone. The inlay echoes
// the nearest court's emblem. All detail remains behind the old stud.
export function masonMark(shop: Courses, y: number, house: number) {
  const { ironwork, rivet } = shop
  const bronze = [0xa97c42, 0x8e9b76, 0x9892a2][house]
  rivet(0, y, 0.108, 0.336, [0x8f6a39, 0x71735c, 0x858181][house])
  rivet(0, y, 0.123, 0.299, [0x622f27, 0x354e47, 0x40324a][house])
  function line(x: number, v: number, a: number, b: number, width = 0.017) {
    const r = Math.hypot(a - x, b - v)
    ironwork((x + a) * 0.5, y + (v + b) * 0.5, 0.14, r + 0.006, width, 0.017, bronze, Math.atan2(b - v, a - x))
  }
  if (house === 0) {
    for (let j = 0; j < 8; j++) {
      const a = (j * Math.PI) / 4,
        s = Math.sin(a),
        c = Math.cos(a)
      const r = j % 2 ? 0.095 : 0.124
      line(s * 0.052, c * 0.052, s * r, c * r, 0.019)
    }
    rivet(0, y, 0.147, 0.079, bronze)
  } else if (house === 1) {
    for (const sign of [-1, 1]) {
      line(0, -0.076, 0.076 * sign, -0.016, 0.024)
      line(0.076 * sign, -0.016, 0.095 * sign, 0.069)
      line(0.08 * sign, 0.018, 0.035 * sign, 0.075)
      line(0.045 * sign, -0.04, 0.023 * sign, 0.008)
    }
    rivet(0, y - 0.069, 0.147, 0.046, bronze)
  } else {
    for (let j = -4; j < 4; j++) {
      const a = j * 0.434,
        b = (j + 1) * 0.434
      const point = (t: number) => 0.016 - 0.102 * Math.cos(t)
      line(point(a), 0.102 * Math.sin(a), point(b), 0.102 * Math.sin(b), 0.014 + 0.031 * Math.cos((a + b) * 0.5))
    }
    // Four points of the star are forged from one square-headed pin.
    ironwork(0.044, y, 0.14, 0.052, 0.052, 0.019, bronze, Math.PI / 4)
    line(0.044, -0.055, 0.044, 0.055, 0.012)
    line(0.007, 0, 0.081, 0, 0.012)
    rivet(0.044, y, 0.147, 0.024, bronze)
  }
}

// Nearby gates inherit a construction detail from their court. The
// sun court kept its flared voussoirs, the forest gate its oak lining
// and the moon gallery a fine outer moulding in pale stone.
export function doorSurround(shop: Courses, house: number, random: Rng) {
  const { stone, board, ironwork } = shop
  const spring = 1.97
  const offset = 0.24
  const radius = 1.403
  const end = Math.acos(offset / radius)
  const worn = random() < 0.5 ? -1 : 1
  for (const side of [-1, 1]) {
    if (house === 1) {
      const post = side * 1.064
      board(post, 1.19, 0.127, 0.121, 1.426, 0.046, 0x42382d)
      for (const y of [0.594, 1.037, 1.827]) {
        ironwork(post, y, 0.15, 0.144, 0.062, 0.015, 0x39322c)
        ironwork(post, y, 0.154, 0.041, 0.041, 0.011, 0x887455, 0.785)
      }
      const cuts = 5
      const step = end / cuts
      for (let i = 0; i < (side === worn ? 3 : 4); i++) {
        const a = (i + 0.5) * step
        const x = side * (1.293 * Math.cos(a) - offset)
        board(x, spring + 1.293 * Math.sin(a), 0.127, 0.363, 0.113, 0.047, 0x382f29, side * (a - Math.PI / 2))
        const t = i * step
        const pin = side * (1.293 * Math.cos(t) - offset),
          y = spring + 1.293 * Math.sin(t)
        ironwork(pin, y, 0.143, 0.161, 0.061, 0.021, 0x453d34, side * t)
        ironwork(pin, y, 0.153, 0.034, 0.034, 0.012, 0x8e7755, side * t + Math.PI / 4)
      }
      continue
    }
    const moon = house === 2
    const tint = moon ? 0xc9c8d2 : 0xc2b49d
    const width = moon ? 0.11 : 0.156
    const cuts = moon ? 7 : 6
    const step = end / cuts
    const length = (2 * radius + width) * Math.tan(step / 2)
    stone(side * 1.138, spring - 0.014, 0.047, 0.249, 0.152, 0.184, tint)
    for (let j = 0; j < cuts - 1; j++) {
      if (side === worn && j === 2 && random() < 0.42) continue
      const a = (j + 0.5) * step
      const raised = !moon && j % 2 === 0
      const r = radius + (raised ? 0.021 : 0)
      const u = side * (r * Math.cos(a) - offset)
      const y = spring + r * Math.sin(a)
      stone(
        u,
        y,
        0.064,
        length + 0.008,
        width + (raised ? 0.043 : 0),
        0.146,
        moon || raised ? tint : 0xaca393,
        side * (a - Math.PI / 2),
      )
    }
    if (moon) stone(side * 1.159, 1.174, 0.037, 0.084, 1.438, 0.182, 0xb9bcc9)
    else stone(side * 1.114, 0.48, 0.047, 0.219, 0.144, 0.194, 0xb49b82)
  }
}

// Survival of the old bridge deck varies from intact stone courses to
// a fragment of the spandrel on a single pier. Build each course inwards
// as far as the curve of the existing structural arch will carry it.
export function dressSpan(
  shop: Courses,
  site: Crossing,
  apex: number,
  offset: number,
  rib: number,
  depth: number,
  random: Rng,
  clear: boolean,
) {
  const { stone, ivy, ironwork } = shop
  const half = site.span * 0.5
  const radius = half + offset
  const deck = apex + 0.35 * rib
  const full = clear && random() < 0.31
  const tall = random() < 0.5 ? 1 : -1
  const count = 9
  const dy = (deck - site.spring) / count
  for (const side of [-1, 1]) {
    const courses = full ? count : Math.floor(random() * 4) + (side === tall && clear ? 4 : 1)
    const face = half + 0.54
    for (let k = 0; k < courses; k++) {
      const y = (k + 0.5) * dy
      const inside = Math.max(0, Math.sqrt(Math.max(0, radius * radius - y * y)) - offset)
      const width = face - inside
      const joint = k === courses - 1 && !full
      const split = width > 1.19 ? (0.46 + 0.19 * random()) * width : 0
      const section = width - split
      stone(
        side * (face - section * 0.5),
        site.spring + y,
        0,
        section + 0.015,
        dy + 0.017,
        depth - 0.034,
        undefined,
        joint ? side * 0.059 : 0,
      )
      if (split) stone(side * (inside + split * 0.5), site.spring + y, 0, split + 0.016, dy + 0.013, depth - 0.039)
    }
    const shoulder = site.spring + courses * dy
    if (!full) {
      const broken = 0.23 + 0.21 * random()
      stone(
        side * (face - 0.31),
        shoulder + 0.047,
        0,
        0.58,
        broken,
        depth - 0.075,
        slate,
        side * (0.083 + 0.136 * random()),
      )
      if (random() < 0.61)
        ivy((face - 0.22) * side, shoulder + 0.119, Math.min(0.508, depth / 2 - 0.03), 1.45, 0.78 + random() * 0.77)
    }
    // Offset buttress courses take the lateral thrust of the arch down
    // to the wall. Each setback catches an edge of grazing moonlight.
    const height = shoulder - coping + (full ? 0.099 : -0.158)
    const steps = 1 + Math.ceil(height / 1.16)
    const width = 0.63 + 0.087 * random()
    const centre = (face + width * 0.33) * side
    const step = height / steps
    for (let j = 0; j < steps; j++) {
      const w = width * (1 - (0.22 * j) / steps)
      const y = coping + step * (j + 0.5)
      stone(centre, y, 0, w, step + 0.04, depth + 0.335 - 0.061 * j)
      if (!j || (j === 2 && steps >= 4)) {
        stone(centre, y + step / 2, 0, w + 0.126, 0.109, depth + 0.471 - 0.061 * j, pale)
      }
    }
    stone(centre, coping + height, 0, width + 0.057, 0.197, depth + 0.241, slate, full ? 0 : side * 0.114)
    // Heel plates on the two faces of the springer, above head height.
    for (const d of [-depth / 2 - 0.106, depth / 2 + 0.106]) {
      const centre = (half - 0.092) * side
      const heel = site.spring + 0.168
      const tilt = 0.213 * side
      ironwork(centre, heel, d, 0.331, 0.058, 0.063, iron)
      ironwork(centre - 0.034 * side, heel + 0.137, d, 0.072, 0.332, 0.055, iron, tilt)
      const face = d + Math.sign(d) * 0.034
      for (const u of [-0.112, 0.112]) ironwork(centre + u, heel, face, 0.046, 0.046, 0.027, rust, Math.PI / 4)
      ironwork(centre - 0.056 * side, heel + 0.24, face, 0.049, 0.049, 0.027, rust, Math.PI / 4 + tilt)
    }
  }
  if (!full) return
  // A few cantilevered stones and a tooth left on the ruined parapet.
  const countDeck = 7
  const width = (2 * (half + 0.54)) / countDeck
  for (let i = -3; i <= 3; i++) {
    const x = i * width
    stone(x, deck + 0.099, 0, width + 0.024, 0.217, depth + 0.224, pale)
    if (i && i % 2 !== 0) stone(x, deck + 0.316, 0, 0.62, 0.29, depth - 0.049)
    if (i === 3 * tall) stone(x - 0.1 * tall, deck + 0.52, 0, 0.46, 0.24, depth - 0.129, slate, 0.19 * tall)
    if (i % 2 === 0) {
      for (const side of [-1, 1]) stone(x, deck - 0.115, (depth * 0.5 + 0.021) * side, 0.186, 0.275, 0.364, slate)
    }
  }
  ivy(tall * 1.15, deck + 0.36, depth * 0.5 + 0.061, 1.94, 1.09)
}

// Both batches use the same fracture line: the loose slabs at its
// shoulders and the grit, moss and grass rooted in the exposed middle.
// Restrict work to the first visible side of each solid cell.
export function* copingJoints(faces: Face[], seed: number) {
  const seen = new Set<number>()
  for (const f of faces) {
    if (seen.has(f.wall)) continue
    seen.add(f.wall)
    const key = seed ^ Math.imul(f.wall, 0x4bed551)
    const random = rng(key)
    const collapse = random()
    if (collapse < 0.18) continue
    const worn = collapse >= 0.63
    const u = (random() - 0.5) * (worn ? 0.71 : 1.65)
    const setback = worn ? 1.21 + 2.08 * random() : 0.859 + 2.782 * random()
    const direction = (random() - 0.5) * (worn ? 0.563 : 0.31)
    const size = 0.73 + 0.33 * random()
    yield { f, key, u, setback, direction, size, worn }
  }
}

// Pilasters carry the iron eyelets and flag rail on either side of the
// playable gong. Leave the central 1.2 m free, even in a gust. The three
// courts use the same proportions but different surviving stonework.
function standard(shop: Courses, plaza: number, random: Rng) {
  const { stone, board, ironwork, rivet, ivy } = shop
  const trim = [0x955230, 0x536f61, 0x776184][plaza]
  const body = [0xbbae9c, 0x879896, 0x9491ac][plaza]
  const cap = [0xdcc297, 0xc3cdc2, 0xc2c0da][plaza]
  for (const side of [-1, 1]) {
    const u = 0.803 * side
    const shell = plaza === 1 ? 0.203 : 0.242
    const d = 0.028
    stone(u, 0.296, d, 0.37, 0.342, 0.195, slate)
    stone(u, 0.494, d, 0.333, 0.09, 0.225, cap)
    for (let row = 0; row < 5; row++) {
      const y = 0.808 + 0.543 * row
      stone(u, y, d, shell, 0.551, 0.164, row === 1 || row === 3 ? body : undefined)
    }
    stone(u, 3.269, d, 0.313, 0.112, 0.212, cap)
    stone(u, 3.416, d, 0.368, 0.212, 0.233, body)
    stone(u, 3.56, d, 0.407, 0.098, 0.24, cap)
    if (plaza === 1) {
      // The watch gallery was repaired with oak stiles and strapwork.
      board(u, 1.891, 0.107, 0.108, 2.692, 0.061, oak)
      for (const y of [0.69, 1.61, 3.058]) {
        ironwork(u, y, 0.136, 0.169, 0.073, 0.032, trim)
        rivet(u, y, 0.146, 0.042, 0x967247)
      }
      ivy(u + 0.21 * side, 3.59, -0.002, 0.531, 0.63 + 0.46 * random())
    } else {
      const sides = plaza ? 2 : 1
      for (let i = 0; i < sides; i++) {
        const x = u + 0.036 * (2 * i + 1 - sides)
        ironwork(x, 1.87, 0.108, plaza ? 0.024 : 0.052, 2.69, 0.031, trim)
      }
      for (const y of [0.612, 1.64, 3.085]) {
        stone(u, y, 0.065, 0.265, 0.087, 0.154, cap)
        rivet(u, y, 0.146, 0.063, 0x976632)
      }
    }
    // A broken horizontal cornice stops outside the hanging cloth.
    stone(side * 0.389, 3.632, 0.036, 0.793, 0.139, 0.206, body)
  }
}

function safePier(shop: Courses, u: number, random: Rng, tall: boolean) {
  const { stone, ironwork, rivet } = shop
  const width = 0.301 + 0.117 * random()
  const levels = tall ? 7 : 3 + Math.floor(random() * 3)
  const step = 0.459
  stone(u, 0.237, 0.012, width + 0.164, 0.259, 0.247, slate)
  for (let row = 0; row < levels; row++) {
    const y = 0.363 + (row + 0.5) * step
    const w = width * (1.036 - row * 0.017)
    stone(u, y, 0.018, w, step + 0.016, 0.173 + 0.034 * random())
    if (row === 0 || row === levels - 1) stone(u, y + 0.167, 0.018, w + 0.129, 0.126, 0.243, row ? pale : slate)
  }
  if (tall) return
  const y = 0.365 + levels * step
  stone(u, y + 0.059, 0.014, width * 0.78, 0.16, 0.168, slate, random() < 0.5 ? 0.23 : -0.135)
  if (random() < 0.37) {
    // Iron dogs stitch two of the fractured courses together.
    const sign = random() < 0.5 ? 1 : -1
    const x = u + sign * 0.051
    ironwork(x, y - 0.912, 0.115, 0.057, 0.351, 0.019, rust, 0.13 * sign)
    for (const s of [-1, 1]) {
      ironwork(x - sign * s * 0.022, y - 0.912 + s * 0.136, 0.117, 0.146, 0.048, 0.02, rust, 0.13 * sign)
      rivet(x - sign * s * 0.022, y - 0.912 + s * 0.136, 0.132, 0.04, dark)
    }
  }
}

// A long retaining wall has an occasional surviving upper course.
// Stepped fracture lines follow the adjacent courses instead of making a
// second, perfectly level row along the whole length of the corridor.
function brokenWall(shop: Courses, random: Rng) {
  const { stone, ivy } = shop
  const side = random() < 0.5 ? -1 : 1
  const layers = 2 + Math.floor(4 * random())
  let span = 2.62 + 0.54 * random()
  const height = 0.278 + 0.096 * random()
  for (let k = 0; k < layers && span > 0.27; k++) {
    const count = Math.ceil(span / 1.13)
    const y = coping - 0.037 + (k + 0.5) * height
    const w = span / count
    for (let j = 0; j < count; j++) {
      const x = (1.92 - w * (j + 0.5)) * side
      const broken = j === count - 1 && k > 0
      const tilt = broken ? side * (0.027 + 0.096 * random()) : 0
      stone(x, y, -0.406, w + 0.018, height + 0.014, 0.719 + 0.107 * random(), undefined, tilt)
    }
    if (k === layers - 1 && random() < 0.7) ivy(side * (1.92 - w * 0.83), y + 0.124, -0.024, w * 1.7, 0.68 + random())
    span -= 0.273 + random() * 0.65
  }
}

export function flank(
  shop: Courses,
  f: Face,
  random: Rng,
  light: Pick<Lighting, 'spawn' | 'lamps'>,
  isStandard: boolean,
  gate: boolean,
  drain: number | undefined,
  taken: Set<number>,
) {
  if (isStandard) {
    standard(shop, f.plaza, random)
    return
  }
  const { point } = f
  const clear = !taken.has(f.wall) && keepsVista(light.spawn, point(0, coping, -0.41), 2.32, coping + 2)
  if (clear && random() < 0.34) {
    brokenWall(shop, random)
    taken.add(f.wall)
  }
  // The outer half metre of each face is already occupied by quoins or
  // gallery supports. Do not lay stone over a gate, light or water outlet.
  if (drain !== undefined) {
    // Chipped returns tie the raised outlet to the old plinth. Green
    // mineral staining runs furthest down on the lower, broken side.
    const washed = random() > 0.5 ? 1 : -1
    for (const sign of [-1, 1]) {
      const wet = sign === washed
      shop.stone(drain + sign * 0.38, 0.259, 0.037, 0.171, 0.223, 0.19, wet ? 0x71867e : 0x908f80)
      shop.stone(drain + sign * 0.462, 0.185, 0.04, 0.264, 0.096, 0.217, wet ? 0x52655d : 0x76847e, 0.12 * sign)
    }
    shop.stone(drain, 0.739, 0.042, 0.121, 0.209, 0.192, 0xb5ad9c)
    return
  }
  if (random() > (gate ? 0.72 : 0.255)) return
  const side = random() < 0.5 ? 1 : -1
  const u = side * (gate ? 1.389 : 0.851 + random() * 0.43)
  const station = point(u, 0, 0.42)
  if (Math.abs(u) > CELL / 2 - 0.78 || light.lamps.some((lamp) => distanceSq(lamp, station) < 0.61 ** 2)) return
  safePier(shop, u, random, gate || random() < 0.47)
  return true
}
