import { CELL, SIZE, WALL_HEIGHT } from '../config/balance'
import { center } from './maze'
import type { Maze, Vec2, Vec3 } from './types'

export interface Face {
  cell: number
  wall: number
  plaza: number
  yaw: number
  point: (u: number, height: number, depth: number) => Vec3
}

// +u runs along the wall. Depth is positive out of the stone, into the lane.
// Generation order is also the tie-break for one banner per side of a square.
export function visibleFaces(maze: Maze) {
  const faces: Face[] = []
  for (const cell of maze.open) {
    const p = center(cell)
    for (const [x, z] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
      const wall = cell - x - z * SIZE
      if (!maze.walls[wall]) continue
      const plaza = maze.plazas.findIndex(i => {
        const dx = (i % SIZE) - (wall % SIZE), dz = Math.floor(i / SIZE) - Math.floor(wall / SIZE)
        return dx * x + dz * z === 2 && Math.abs(dx * z - dz * x) <= 1
      })
      faces.push({
        cell, wall, plaza, yaw: Math.atan2(x, z),
        point: (u, y, depth) => ({
          x: p.x + x * (depth - CELL / 2) + z * u,
          y,
          z: p.z + z * (depth - CELL / 2) - x * u,
        }),
      })
    }
  }
  return faces
}

export function standards(faces: Face[]) {
  const flags = new Map<string, Face>()
  for (const face of faces) {
    const key = face.plaza + '/' + face.yaw
    if (face.plaza >= 0 && !flags.has(key)) flags.set(key, face)
  }
  return [...flags.values()]
}

export interface Gong extends Vec3 {
  plaza: number
  yaw: number
}
export const gongRadius = .446
export const gongHeight = 1.13
export const gongDepth = .144
export const bellCooldown = 45
export const chimeFlight = .86

// The bronze boss stands just proud of the masonry, within camera clearance.
export const gongsFor = (maze: Maze): Gong[] => standards(visibleFaces(maze)).map(f => ({
  ...f.point(0, gongHeight, gongDepth), yaw: f.yaw, plaza: f.plaza,
}))

export interface Crossing extends Vec2 {
  yaw: number
  cell: number
  span: number
  spring: number
}

export function crossings(maze: Maze, spawn: Vec2 & { yaw: number }, random: () => number) {
  const bays: Crossing[] = []
  const fx = Math.sin(spawn.yaw), fz = Math.cos(spawn.yaw)
  const choices = []
  for (const i of maze.open) {
    const w = maze.walls
    const north = w[i - 1] && w[i + 1]
    const east = w[i - SIZE] && w[i + SIZE]
    if (!north && !east) continue
    const p = center(i)
    const dx = p.x - spawn.x, dz = p.z - spawn.z
    const along = dx * fx + dz * fz
    const cross = dx * fz - dz * fx
    // Give the first approach a frame. Leave open space beyond it for
    // the moon. Face the stone's widest opening towards the long run.
    const first = along > 4 && along < 6 && Math.abs(cross) < .1
    if (!first && along > -8 && along < 24 && Math.abs(cross) < 3.7) continue
    choices.push({ ...p, yaw: north ? 0 : Math.PI / 2, cell: i, weight: first ? -1 : random() })
  }
  choices.sort((a, b) => a.weight - b.weight)
  for (const choice of choices) {
    if (bays.some(b => (b.x-choice.x)**2 + (b.z-choice.z)**2 < 8.8**2)) continue
    const spring = WALL_HEIGHT + (choice.weight < 0 ? .62 : .23 + .66 * random())
    // A pier must clear the centre sconce and postern of each wall. At
    // the opening, nearer supports leave the moon inside the archway.
    const side = choice.weight < 0 ? -1.635 : (choice.cell%3 ? 1.635 : -1.635)
    const x = choice.x + side * (choice.weight < 0 ? fx : Math.sin(choice.yaw))
    const z = choice.z + side * (choice.weight < 0 ? fz : Math.cos(choice.yaw))
    bays.push({ cell: choice.cell, x, z, yaw: choice.yaw, span: CELL + .63, spring })
    if (bays.length === 17) break
  }
  return bays
}
