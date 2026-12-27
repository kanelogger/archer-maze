import { CELL, SIZE, VISION } from '../config/balance'
import { hasLineOfSight, wallFraction } from './collision'
import { distanceSq } from './math'
import { center } from './maze'
import type { Maze, Vec2 } from './types'

const TAU = Math.PI * 2
const EPSILON = 1e-6
const CIRCLE_SAMPLES = 128
const BASE_ANGLES = Array.from({ length: CIRCLE_SAMPLES }, (_, i) => i * TAU / CIRCLE_SAMPLES)
const INSET = CELL / 2 - EPSILON

// DDA here only finds the exact first intersection of a particular segment.
// Sampling directions are dictated by wall endpoints on BOTH sides of a corner.
export class FogOfWar {
  readonly polygon: Vec2[] = []
  readonly explored: Uint8Array
  private readonly vertices: Vec2[] = []
  private previous?: Vec2

  constructor(private readonly maze: Maze) {
    this.explored = new Uint8Array(maze.walls.length)
    const { walls } = maze
    for (let z = 1; z < SIZE; z++) {
      for (let x = 1; x < SIZE; x++) {
        const i = z * SIZE + x
        const count = walls[i] + walls[i - 1] + walls[i - SIZE] + walls[i - SIZE - 1]
        if (count && count < 4) this.vertices.push({ x: x * CELL, z: z * CELL })
      }
    }
  }

  visible(point: Vec2): boolean {
    const eye = this.previous
    return !!eye && distanceSq(eye, point) <= VISION * VISION && hasLineOfSight(this.maze, eye, point)
  }

  update(p: Vec2) {
    if (this.previous && p.x === this.previous.x && p.z === this.previous.z) return
    this.previous = { x: p.x, z: p.z }
    const angles = [...BASE_ANGLES]
    for (const vertex of this.vertices) {
      if (distanceSq(vertex, p) > VISION * VISION) continue
      const angle = Math.atan2(vertex.z - p.z, vertex.x - p.x)
      for (let side = -1; side <= 1; side++) angles.push((angle + side * EPSILON + TAU) % TAU)
    }
    angles.sort((a, b) => a - b)
    this.polygon.length = 0
    let previous = -Infinity
    for (const angle of angles) {
      if (angle - previous < 1e-10) continue
      previous = angle
      const dx = VISION * Math.cos(angle), dz = VISION * Math.sin(angle)
      const t = Math.min(1, wallFraction(this.maze, p, dx, dz, this.explored))
      this.polygon.push({ x: p.x + dx * t, z: p.z + dz * t })
    }

    // A point is in the continuous visibility polygon iff its radial segment
    // reaches it unoccluded. Inset corners slightly toward the tile being tested.
    const visible = (x: number, z: number) => {
      const dx = x - p.x, dz = z - p.z
      return dx * dx + dz * dz <= VISION * VISION && wallFraction(this.maze, p, dx, dz) === Infinity
    }
    for (const i of this.maze.open) {
      if (this.explored[i]) continue
      const { x, z } = center(i)
      if (visible(x, z) || visible(x - INSET, z - INSET) || visible(x - INSET, z + INSET) ||
          visible(x + INSET, z - INSET) || visible(x + INSET, z + INSET)) this.explored[i] = 1
    }
  }
}
