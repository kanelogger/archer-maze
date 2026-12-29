import { sweep } from '../core/collision'
import { clamp, distanceSq } from '../core/math'
import type { Actor, Maze, Vec3 } from '../core/types'

export type Shot = 'portrait' | 'pursuit' | 'arrow' | 'story'
export type Lens = {
  shot: Shot
  yaw: number
  tilt: number
  radius: number
  focal: number
  lift: number
}

/** An orbit is a swept lens, not a camera translated through walls. */
export function orbit(maze:Maze, focus: Vec3, lens: Lens) {
  const back = lens.radius*Math.cos(lens.tilt)
  const eye = {
    x:focus.x-back*Math.sin(lens.yaw),
    y:clamp(focus.y+Math.sin(lens.tilt)*lens.radius,.19,3.44),
    z:focus.z-back*Math.cos(lens.yaw),
  }
  const hit = sweep(maze,focus,eye,[],-1,.285)
  if (!hit) return eye
  // A target can touch masonry (a projectile has a smaller sweep radius).
  // Retreat along the open half-space before limiting the lens distance.
  if (distanceSq(hit.point,focus)<.04)
    return sweep(maze,focus,eye,[],-1,.118)?.point ?? eye
  return hit.point
}

export function portrait(maze: Maze, p:Actor, front = false): Lens {
  const focus={x:p.x,y:p.height*.58,z:p.z}
  const base=p.yaw+(front?Math.PI:0)
  const lens:Lens = {
    shot:front?'portrait':'pursuit',yaw:base,tilt:front?.024:.153,
    radius:(front?2.49:3.84)*p.scale,focal:front?39:26,lift:front?.31:0,
  }
  // Choose the three-quarter angle with room for the whole body.
  let best=-Infinity, yaw=base
  for (const angle of [-.78,.78,-.4,.4,-1.23,1.23,0]) {
    lens.yaw=base+angle
    const eye=orbit(maze,focus,lens)
    const score=Math.sqrt(distanceSq(eye,focus))-.67*Math.abs(.78-Math.abs(angle))
    if(score>best){yaw=lens.yaw;best=score}
  }
  lens.yaw=yaw
  return lens
}
