import { SIZE, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { distance } from '../core/math'
import { neighbors } from '../core/maze'
import type { Maze, Vec2 } from '../core/types'

export function visible(maze: Maze, eye: Vec2, point: Vec2): boolean {
  return distance(eye, point) <= VISION && hasLineOfSight(maze, eye, point)
}

// Spread eight 400ms planning cycles three simulation ticks apart.
export function planningTurn(tick: number, id: number): boolean {
  return (tick - 1) % 24 === id * 3
}

function heuristic(a: number, b: number) {
  return Math.abs(a % SIZE - b % SIZE) + Math.abs(Math.floor(a / SIZE) - Math.floor(b / SIZE))
}

/** A* on cardinal passages. The returned path omits the current cell. */
export function findPath(maze: Maze, start: number, goal: number): number[] {
  if (start === goal || maze.walls[start] !== 0 || maze.walls[goal] !== 0) return []
  const cost = new Int16Array(maze.walls.length).fill(-1)
  const parent = new Int16Array(maze.walls.length)
  const estimate = new Int16Array(maze.walls.length)
  const open = [start]
  cost[start] = 0

  // On this 19x19 maze the frontier is small; ties favour progress to the goal.
  while (open.length) {
    let best = 0
    for (let i = 1; i < open.length; i++) {
      const a = open[i], b = open[best]
      if (estimate[a] < estimate[b] || (estimate[a] === estimate[b] && cost[a] > cost[b])) best = i
    }
    const here = open[best]
    open[best] = open[open.length - 1]
    open.pop()
    if (here === goal) {
      const path: number[] = []
      for (let i = goal; i !== start; i = parent[i]) path.push(i)
      return path.reverse()
    }
    for (const next of neighbors(maze, here)) {
      const nextCost = cost[here] + 1
      if (cost[next] === -1) open.push(next)
      else if (cost[next] <= nextCost) continue
      cost[next] = nextCost
      estimate[next] = nextCost + heuristic(next, goal)
      parent[next] = here
    }
  }
  return []
}
