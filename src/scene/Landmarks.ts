import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import { WALL_HEIGHT } from '../config/balance'
import { center } from '../core/maze'
import type { Batch } from './Batch'

export interface Landmark {
  plaza: number
  wall: number
  yaw: number
}

type Fittings = Record<
  'stones' | 'oak' | 'cage' | 'rivets' | 'roofs' | 'rings' | 'ivy',
  Pick<Batch, 'add' | 'link'>
>
const pi = Math.PI
const gold = 0xf7bc61,
  bronze = 0xba783b,
  iron = 0x363743
const limestone = 0xe0ddd2,
  granite = 0xabb5bf

// Local +Z faces the plaza. The outermost course sits inside the existing
// coping. Only the plinth's bottom 2 cm are bedded into the wall itself.
function workshop(site: Landmark, parts: Fittings) {
  const { x, z } = center(site.wall)
  const sn = Math.sin(site.yaw),
    cs = Math.cos(site.yaw)
  const at = (u: number, y: number, d = 0) => ({
    x: x + cs * u + sn * (0.42 + d),
    y: WALL_HEIGHT + y,
    z: z - sn * u + cs * (0.42 + d),
  })
  const tilt = (roll = 0, pitch = 0) => Quaternion.RotationYawPitchRoll(site.yaw, pitch, roll)
  const front = tilt()
  const stone = (
    u: number,
    y: number,
    w: number,
    h: number,
    depth: number,
    tint = granite,
    d = 0,
    roll = 0,
  ) => parts.stones.add(at(u, y, d), w, h, depth, tint, roll ? tilt(roll) : front)
  const disc = (u: number, y: number, d: number, width: number, h: number, tint: number) =>
    parts.rivets.add(at(u, y, d), width, h, width, tint, front)
  const stud = (u: number, y: number, d: number, width: number, tint = gold) =>
    parts.rivets.add(at(u, y, d), width, 0.067, width, tint, tilt(0, pi / 2))
  for (const side of [-1, 1]) {
    stone(0.89 * side, 0.085, 1.79, 0.21, 1.63, limestone)
    stone(1.09 * side, 0.255, 1.12, 0.185, 1.37)
  }
  stone(0, 0.255, 1.11, 0.185, 1.37, 0xc7cad1)
  return { ...parts, at, tilt, front, stone, disc, stud }
}
type Workshop = ReturnType<typeof workshop>

// Red sun. A bell suspended from an oak headstock behind a stone arch.
function belfry({ at, tilt, front, stone, disc, stud, rings, cage, oak, roofs, rivets }: Workshop) {
  for (const sign of [-1, 1]) {
    const u = sign * 1.19
    stone(u, 0.44, 0.81, 0.25, 1.12, limestone)
    for (let i = 0; i < 4; i++) stone(u, 0.7 + 0.301 * i, 0.55, 0.328, 0.86, i % 2 ? granite : 0xc6ccd0)
    stone(u, 1.76, 0.68, 0.113, 0.94, 0x8e8380)
    stone(u, 1.87, 0.82, 0.16, 1.04, limestone)
    cage.add(at(u, 1.12, 0.426), 0.174, 1.08, 0.048, 0x982c38, front)
    for (const y of [0.68, 1.55]) stud(u, y, 0.465, 0.092)
  }
  // Rotate the dressed blocks around the springing line. The keystone
  // projects past the archivolt and carries the sun's vertical spindle.
  for (let i = -6; i <= 6; i++) {
    const a = (i * pi) / 13
    stone(
      1.19 * Math.sin(a),
      1.93 + 1.19 * Math.cos(a),
      0.34,
      i ? 0.51 : 0.72,
      i ? 0.8 : 0.95,
      i % 2 ? 0xc0c4c7 : limestone,
      0,
      -a,
    )
  }
  oak.add(at(0, 1.94), 2.39, 0.18, 0.24, 0x8b4a31, front)
  for (const sign of [-1, 1]) {
    cage.add(at(0.45 * sign, 1.94), 0.069, 0.21, 0.27, iron, front)
    stud(0.45 * sign, 1.94, 0.144, 0.073)
  }
  disc(0, 1.78, 0, 0.2, 0.23, bronze)
  disc(0, 1.615, 0, 0.55, 0.11, gold)
  disc(0, 1.39, 0, 0.676, 0.4, bronze)
  roofs.add(at(0, 1.117), 1.21, 0.472, 1.21, 0xc58a47, front)
  disc(0, 0.916, 0, 1.2, 0.075, gold)
  disc(0, 0.87, 0, 1.077, 0.028, iron)
  disc(0, 0.78, 0, 0.115, 0.21, iron)
  disc(0, 0.658, 0, 0.194, 0.138, bronze)
  for (const y of [1.29, 1.52]) disc(0, y, 0, 0.715, 0.043, gold)
  const y = 3.84
  rings.add(at(0, y), 7.2, 7.2, 7.2, gold, tilt(0, pi / 2))
  stud(0, y, 0, 0.266)
  for (let i = 0; i < 12; i++) {
    const a = (i * pi) / 6
    const ray = (r: number) => at(r * Math.sin(a), y + r * Math.cos(a))
    rivets.link(ray(0.09), ray(i % 3 ? 0.401 : 0.545), 0.046, gold)
  }
}

// Green antlers. Two watch turrets with slit openings, verdigris roofs
// and a branching bronze hart on the low parapet between the spires.
function watch({ at, front, stone, disc, cage, rivets, roofs, ivy }: Workshop) {
  stone(0, 0.58, 1.41, 0.51, 0.9)
  stone(0, 0.9, 1.55, 0.18, 1.07, limestone)
  disc(0, 1.073, 0, 0.34, 0.2, bronze)
  for (const sign of [-1, 1]) {
    const u = 1.205 * sign
    stone(u, 0.454, 1.061, 0.29, 1.15, limestone)
    stone(u, 0.744, 0.872, 0.336, 0.928)
    for (const side of [-1, 1]) {
      for (const y of [1.095, 1.485]) {
        stone(u + side * 0.24, y, 0.382, 0.422, 0.93, side === sign ? 0xbcc6ce : granite)
      }
    }
    cage.add(at(u, 1.3, -0.208), 0.214, 0.846, 0.099, iron, front)
    stone(u, 1.748, 0.96, 0.201, 1.013, limestone)
    stone(u, 1.908, 1.115, 0.175, 1.124)
    disc(u, 2.024, 0, 1.31, 0.112, 0x527264)
    roofs.add(at(u, 2.795), 1.334, 1.49, 1.334, 0x418977, front)
    for (const y of [2.44, 2.99, 3.495]) {
      disc(u, y, 0, 1.38 - (y - 2.05) * 0.66, 0.043, 0x688574)
    }
    roofs.add(at(u, 3.68), 0.403, 0.33, 0.403, bronze, front)
    disc(u, 3.919, 0, 0.065, 0.239, gold)
    disc(u, 3.852, 0, 0.131, 0.095, gold)
    ivy.add(at(u, 0.678, 0.502), 0.99, 0.655, 1, 0x9cba89, front)
    const tine = (x: number, y: number, dx: number, dy: number, width: number) =>
      rivets.link(at(sign * x, y, 0.093), at(sign * dx, dy, 0.093), width, gold)
    tine(0, 1.11, 0.422, 1.55, 0.119)
    tine(0.41, 1.521, 0.535, 2.029, 0.099)
    tine(0.529, 1.994, 0.442, 2.342, 0.067)
    tine(0.459, 1.726, 0.233, 1.973, 0.078)
    tine(0.239, 1.95, 0.212, 2.182, 0.054)
    tine(0.314, 1.432, 0.096, 1.543, 0.079)
  }
}

// Violet crescent. A monumental armillary with an inclined ecliptic and a
// pierced moon. The narrow metal sections share the lantern pin geometry.
function armillary({ at, tilt, front, stone, disc, stud, rivets, roofs, ivy }: Workshop) {
  stone(0, 0.49, 2.117, 0.37, 1.16, 0x928ca8)
  stone(0, 0.738, 1.85, 0.205, 1.087, limestone)
  disc(0, 0.867, 0, 1.18, 0.147, 0x6b486d)
  disc(0, 0.988, 0, 0.884, 0.112, gold)
  ivy.add(at(-0.87, 0.62, 0.588), 1.09, 0.565, 1, 0xb6bba0, front)
  const y = 2.34
  const rim = (a: number) => at(1.31 * Math.sin(a), y + 1.31 * Math.cos(a))
  const orbit = (a: number) =>
    at(1.184 * Math.cos(a), y + 0.476 * Math.cos(a) + 0.28 * Math.sin(a), 1.21 * Math.sin(a))
  for (let i = 0; i < 32; i++) {
    const a = (i * pi) / 16,
      b = a + pi / 16
    rivets.link(rim(a - 0.009), rim(b + 0.009), 0.14, 0xd0a362)
    rivets.link(orbit(a - 0.008), orbit(b + 0.008), 0.078, 0x9875a1)
    if (i % 2 === 0) {
      const peg = rim(a)
      const reach = i % 4 ? 1.41 : 1.524
      rivets.link(peg, at(reach * Math.sin(a), y + reach * Math.cos(a)), 0.088, gold)
      stud(1.31 * Math.sin(a), y + 1.31 * Math.cos(a), 0.078, 0.12)
    }
  }
  // A vertical pin carries the inner crescent and the four-point star.
  rivets.link(at(0, 1.034), at(0, 3.934), 0.065, 0xb88a53)
  disc(0, 3.928, 0, 0.19, 0.15, gold)
  const moon = (a: number) => at(0.06 - 0.697 * Math.sin(a), y + 0.707 * Math.cos(a), 0.07)
  for (let i = 0; i < 14; i++) {
    const a = (i * pi) / 14,
      b = a + pi / 14
    rivets.link(moon(a - 0.018), moon(b + 0.018), 0.027 + 0.31 * Math.sin((a + b) / 2), 0xffdf98)
  }
  rivets.link(at(0, y), at(0.448, y), 0.048, bronze)
  for (let j = 0; j < 4; j++) {
    const a = (j * pi) / 2
    roofs.add(
      at(0.448 - 0.165 * Math.sin(a), y + 0.165 * Math.cos(a)),
      0.233,
      0.377,
      0.233,
      0xf5cd78,
      tilt(a),
    )
  }
  for (const sign of [-1, 1]) {
    disc(1.362 * sign, 0.445, 0, 0.438, 0.238, 0x6d5272)
    roofs.add(at(1.362 * sign, 0.767), 0.438, 0.449, 0.438, 0x6d557b, front)
  }
}

export function buildLandmarks(sites: Landmark[], parts: Fittings) {
  // Match the ordered red, green and purple plaza rings on the minimap.
  const shapes = [belfry, watch, armillary]
  for (const site of sites) shapes[site.plaza](workshop(site, parts))
}
