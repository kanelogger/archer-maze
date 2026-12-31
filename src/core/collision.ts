import {
  AIM_RANGE,
  ARROW_RADIUS,
  CELL,
  FULL_SPEED,
  GRAVITY,
  MAX_APEX,
  MAX_CHARGE,
  MAX_PITCH,
  MUZZLE_HEIGHT,
  MUZZLE_OFFSET,
  SIZE,
  TAP_SPEED,
  WALL_HEIGHT,
} from '../config/balance'
import { clamp, distance, forward } from './math'
import type { Actor, Aim, Maze, Vec2, Vec3 } from './types'

// First entry on a finite segment. A vertical capsule is a cylinder plus its two end balls.
function capsuleEntry(a: Vec3, b: Vec3, center: Vec3, radius: number, height: number, padding: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y,
    dz = b.z - a.z
  const x = a.x - center.x,
    z = a.z - center.z
  const ay = a.y - center.y
  const y0 = radius,
    y1 = height - radius
  const r = radius + padding
  const radial = x * x + z * z - r * r
  const offset = ay - clamp(ay, y0, y1)
  if (radial + offset * offset <= 0) return 0

  const horizontal = dx * dx + dz * dz
  const along = x * dx + z * dz
  const discriminant = along * along - horizontal * radial
  if (discriminant < 0) return Infinity
  if (horizontal > 0) {
    const t = (-along - Math.sqrt(discriminant)) / horizontal
    const y = ay + t * dy
    if (t >= 0 && t <= 1 && y >= y0 && y <= y1) return t
  }

  const lengthSq = horizontal + dy * dy
  let first = Infinity
  for (let cap = 0; cap < 2; cap++) {
    const y = ay - (cap === 0 ? y0 : y1)
    const dot = along + y * dy
    const d = dot * dot - lengthSq * (radial + y * y)
    if (d < 0) continue
    const t = (-dot - Math.sqrt(d)) / lengthSq
    if (t >= 0 && t <= 1 && t < first) first = t
  }
  return first
}

// Exact segment/grid intersection. At a shared vertex check BOTH side tiles
// before stepping diagonally, so two touching corners never become a peephole.
export function wallFraction(maze: Maze, a: Vec2, dx: number, dz: number, explored?: Uint8Array) {
  const gx = Math.floor(a.x / CELL),
    gz = Math.floor(a.z / CELL)
  let tile = gz * SIZE + gx
  if (maze.walls[tile] !== 0) return 0
  const sx = dx < 0 ? -1 : 1,
    sz = dz < 0 ? -SIZE : SIZE
  const stepX = dx ? CELL / Math.abs(dx) : Infinity
  const stepZ = dz ? CELL / Math.abs(dz) : Infinity
  let tx = dx ? ((gx + Number(dx > 0)) * CELL - a.x) / dx : Infinity
  let tz = dz ? ((gz + Number(dz > 0)) * CELL - a.z) / dz : Infinity
  while (tx <= 1 || tz <= 1) {
    const t = Math.min(tx, tz)
    if (Math.abs(tx - tz) < 1e-10) {
      if (maze.walls[tile + sx] || maze.walls[tile + sz]) {
        if (explored) {
          if (maze.walls[tile + sx]) explored[tile + sx] = 1
          if (maze.walls[tile + sz]) explored[tile + sz] = 1
        }
        return t
      }
      tile += sx + sz
      tx += stepX
      tz += stepZ
    } else if (tx < tz) {
      tile += sx
      tx += stepX
    } else {
      tile += sz
      tz += stepZ
    }
    if (maze.walls[tile] !== 0) {
      if (explored) explored[tile] = 1
      return t
    }
  }
  return Infinity
}

export function hasLineOfSight(maze: Maze, a: Vec2, b: Vec2) {
  return wallFraction(maze, a, b.x - a.x, b.z - a.z) === Infinity
}

export function moveCircle(maze: Maze, p: Vec2, delta: Vec2, radius: number): Vec2 {
  let x = p.x,
    z = p.z
  // Small enough to keep the center outside any obstacle even on a large step.
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(delta.x), Math.abs(delta.z)) / (radius * 0.5)))
  for (let step = 0; step < steps; step++) {
    x += delta.x / steps
    z += delta.z / steps
    // All radii are smaller than half a tile. Project against the nearest
    // faces first, so a seam between flush tiles never nudges an actor sideways.
    const i = Math.floor(x / CELL),
      j = Math.floor(z / CELL)
    const index = j * SIZE + i
    const sx = x < (i + 0.5) * CELL ? -1 : 1
    const sz = z < (j + 0.5) * CELL ? -1 : 1
    const edgeX = (i + Number(sx > 0)) * CELL,
      edgeZ = (j + Number(sz > 0)) * CELL
    if (Math.abs(x - edgeX) < radius && maze.walls[index + sx]) x = edgeX - sx * radius
    if (Math.abs(z - edgeZ) < radius && maze.walls[index + sz * SIZE]) z = edgeZ - sz * radius
    if (!maze.walls[index + sz * SIZE + sx]) continue
    const dx = x - edgeX,
      dz = z - edgeZ
    const d2 = dx * dx + dz * dz
    if (d2 >= radius * radius || d2 === 0) continue
    const push = radius / Math.sqrt(d2) - 1
    x += dx * push
    z += dz * push
  }
  return { x, z }
}

// Clip a segment against the wall slabs. Character shots and the camera arm
// share this cast, with a different horizontal safety margin for each.
function wallEntry(maze: Maze, a: Vec3, b: Vec3, radius: number) {
  const dx = b.x - a.x,
    dz = b.z - a.z,
    dy = b.y - a.y
  let start = 0,
    end = 1
  if (dy === 0) {
    if (a.y >= WALL_HEIGHT || a.y < 0) return Infinity
  } else {
    const t0 = -a.y / dy,
      t1 = (WALL_HEIGHT - a.y) / dy
    start = Math.max(0, Math.min(t0, t1))
    end = Math.min(1, Math.max(t0, t1))
    if (start > end) return Infinity
  }

  let first = Infinity
  const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - radius) / CELL))
  const z0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - radius) / CELL))
  const x1 = Math.min(SIZE - 1, Math.floor((Math.max(a.x, b.x) + radius) / CELL))
  const z1 = Math.min(SIZE - 1, Math.floor((Math.max(a.z, b.z) + radius) / CELL))
  for (let z = z0; z <= z1; z++) {
    const lowZ = z * CELL - radius,
      highZ = (z + 1) * CELL + radius
    let enterZ = start,
      exitZ = end
    if (dz === 0) {
      if (a.z < lowZ || a.z > highZ) continue
    } else {
      const t0 = (lowZ - a.z) / dz,
        t1 = (highZ - a.z) / dz
      enterZ = Math.max(start, Math.min(t0, t1))
      exitZ = Math.min(end, Math.max(t0, t1))
      if (enterZ > exitZ || enterZ > first) continue
    }
    for (let x = x0; x <= x1; x++) {
      if (!maze.walls[z * SIZE + x]) continue
      const lowX = x * CELL - radius,
        highX = (x + 1) * CELL + radius
      if (dx === 0) {
        if (a.x >= lowX && a.x <= highX) first = enterZ
      } else {
        const t0 = (lowX - a.x) / dx,
          t1 = (highX - a.x) / dx
        const enter = Math.max(enterZ, Math.min(t0, t1))
        if (enter < first && enter <= Math.min(exitZ, Math.max(t0, t1))) first = enter
      }
    }
  }
  return first
}

function raycast(maze: Maze, a: Vec3, b: Vec3, actors: Actor[], owner: number, radius: number) {
  let first = wallEntry(maze, a, b, radius)
  let hit: Actor | undefined
  if (a.y <= 0) first = 0
  else if (b.y <= 0) first = Math.min(first, a.y / (a.y - b.y))
  for (const actor of actors) {
    if (actor.id === owner || actor.hp <= 0) continue
    const t = capsuleEntry(a, b, actor, actor.radius, actor.height, radius)
    if (t < first) {
      first = t
      hit = actor
    }
  }
  if (first === Infinity) return null
  return {
    point: {
      x: a.x + (b.x - a.x) * first,
      y: a.y + (b.y - a.y) * first,
      z: a.z + (b.z - a.z) * first,
    },
    actor: hit,
  }
}

export function sweep(
  maze: Maze,
  from: Vec3,
  to: Vec3,
  actors: Actor[],
  owner: number,
  radius = ARROW_RADIUS,
) {
  return raycast(maze, from, to, actors, owner, radius)
}

// A jumping archer can see over the parapet but cannot shoot through
// its top. Keep a shaft's clearance for the tallest archer's full jump.
// The sight, actual launch, computer aim and solo verifier use this origin.
export const launchCeiling = WALL_HEIGHT - .012

export function muzzle(actor: Actor): Vec3 {
  const offset = MUZZLE_OFFSET * actor.scale
  return {
    x: actor.x + Math.sin(actor.yaw) * offset,
    y: Math.min(actor.y + MUZZLE_HEIGHT * actor.scale, launchCeiling),
    z: actor.z + Math.cos(actor.yaw) * offset,
  }
}

export function maxPitch(speed: number, h: number) {
  const maxUp = Math.sqrt(2 * GRAVITY * Math.max(0, MAX_APEX - h))
  return Math.min(MAX_PITCH, Math.asin(Math.min(1, maxUp / speed)))
}

export function arrowSpeed(charge: number) {
  return TAP_SPEED + (FULL_SPEED - TAP_SPEED) * clamp(charge / MAX_CHARGE, 0, 1)
}

// Rationalize the low-angle solution so close shots don't lose precision.
function requiredPitch(from: Vec3, to: Vec3, speed: number) {
  const d = distance(from, to),
    dy = to.y - from.y,
    v2 = speed * speed
  const c = GRAVITY * d * d + 2 * dy * v2
  const determinant = v2 * v2 - GRAVITY * c
  if (determinant < 0) return Infinity
  return Math.atan2(c, d * (v2 + Math.sqrt(determinant)))
}

export function ballisticPitch(from: Vec3, to: Vec3, speed: number) {
  return Math.min(maxPitch(speed, from.y), requiredPitch(from, to, speed))
}

function pointAlong(from: Vec3, yaw: number, pitch: number, length: number): Vec3 {
  const dir = forward(yaw),
    horizontal = length * Math.cos(pitch)
  return {
    x: from.x + dir.x * horizontal,
    y: from.y + length * Math.sin(pitch),
    z: from.z + dir.z * horizontal,
  }
}

// A shoulder camera may see someone behind the bow. Ignore only capsules
// wholly behind its launch plane for sighting, preserving point-blank
// overlaps. Never use this filter for a projectile already in flight.
export function aimCandidate(from: Vec3, dir: Vec2, other: Actor) {
  const depth = (other.x - from.x) * dir.x + (other.z - from.z) * dir.z
  return depth + other.radius + ARROW_RADIUS >= 0
}

export function aim(maze: Maze, actor: Actor, actors: Actor[], charge: number, camera?: Vec3,
  objectPlane?:(camera:Vec3,target:Vec3)=>Vec3|undefined): Aim {
  const from = muzzle(actor),
    speed = arrowSpeed(charge)
  const limit = maxPitch(speed, from.y)
  let { yaw, pitch } = actor
  let target = pointAlong(camera ?? from, yaw, pitch, AIM_RANGE)
  let blocked = false
  let shard = false
  if (camera) {
    const dir = forward(yaw)
    const candidates = actors.filter((other) => aimCandidate(from, dir, other))
    const hit = raycast(maze, camera, target, candidates, actor.id, 0)
    if (hit) {
      const range = Math.hypot(hit.point.x - camera.x, hit.point.y - camera.y, hit.point.z - camera.z)
      // At high levels the shoulder arm alone exceeds 3 m. When it sees a
      // corner beside the archer, keep the zeroing point in front of the bow.
      const depth = (from.x - camera.x) * dir.x + (from.z - camera.z) * dir.z
      const minimum = Math.max(3, (depth + ARROW_RADIUS) / Math.cos(pitch))
      target = range < minimum ? pointAlong(camera, yaw, pitch, minimum) : hit.point
    }
    // A visible collectible can provide a nearer depth plane on the
    // original sight line. Never move that line sideways or steal a hit.
    if(objectPlane && !hit?.actor) {
      const near=objectPlane(camera,target)
      if(near && wallEntry(maze,from,near,ARROW_RADIUS)>=1) {
        target=near
        shard=true
      }
    }
    // Avoid reporting the intended impact face itself as an obstruction.
    // The camera may clear a wall during a jump. Above the trajectory
    // limit even the flattest legal shot cannot climb to that sight line.
    const course = from.y >= MAX_APEX && target.y > from.y ? { ...target, y: from.y } : target
    const obstruction = wallEntry(maze, from, target, 0)
    const padded = wallEntry(maze, from, course, ARROW_RADIUS)
    blocked = obstruction < 1 - 1e-6 || padded * distance(from, target) < 1.5 || (!!hit?.actor && padded < 1)
    yaw = Math.atan2(target.x - from.x, target.z - from.z)
    pitch = requiredPitch(from, target, speed)
  }
  const velocity = pointAlong({ x: 0, y: 0, z: 0 }, yaw, Math.min(pitch, limit), speed)
  return { target, velocity, blocked, outOfRange: pitch > limit, ...(shard?{shard:true}:{}) }
}
