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

// A legal camera position can still sit inside the other archer's bow.
// Rank only the initial preset. Orbiting by hand stays entirely free.
function obstruction(eye:Vec3,focus:Vec3,subject:Actor,cast:readonly Actor[]) {
  const span=Math.max(.001,Math.sqrt(distanceSq(eye,focus)))
  const x=(focus.x-eye.x)/span,z=(focus.z-eye.z)/span
  let cost=0
  for(const a of cast){
    const s=a.scale,dx=a.x-eye.x,dz=a.z-eye.z
    const height=a.y+.57*a.height
    const check=(east:number,north:number,width:number)=>{
      const along=east*x+north*z
      if(along<-width||along>span+.18*s)return 0
      const u=clamp(along/span,0,1)
      const y=eye.y+u*(focus.y-eye.y)
      if(Math.abs(y-height)>.54*a.height+.25*subject.scale)return 0
      const side=Math.abs(east*z-north*x)
      // Reserve room for the projected shoulders. Near the lens allow
      // for the player looking straight down the length of a weapon.
      const zone=width+.32*u*subject.scale
      return clamp(1.58-side/zone,0,1)*(1.12-.27*u)
    }
    const reach=(a.role==='assassin'?.67:a.charging?.84:.51)*s
    const grip=a.role==='archer'?.13*s:0
    const sin=Math.sin(a.yaw),cos=Math.cos(a.yaw)
    const weapon=check(dx+sin*reach+cos*grip,dz+cos*reach-sin*grip,(a.role==='assassin'?.63:.44)*s)
    cost=Math.max(cost,check(dx,dz,.48*s),1.06*weapon)
  }
  return cost
}

export function portrait(maze:Maze,p:Actor,front=false,cast:readonly Actor[]=[]):Lens {
  const base=p.yaw+(front?Math.PI:0)
  const lens:Lens = {
    shot:front?'portrait':'pursuit',yaw:base,tilt:front?.024:.153,
    radius:(front?2.49:3.84)*p.scale,focal:front?39:26,lift:front?.31:0,
  }
  const focus={x:p.x,y:p.y+clamp(p.height*(p.hp?.58:.31)+lens.lift,.22,3.18),z:p.z}
  const crowd=cast.filter(a=>a.id!==p.id&&a.hp&&distanceSq(p,a)<(lens.radius+1.65*a.scale)**2)
  // Preserve the established three-quarter view in clear air. Extra angles
  // let the subject and a close attack read side by side in a narrow lane.
  const angles=[-.78,.78,-.4,.4,-1.23,1.23,0]
  if(crowd.length)angles.push(-1.48,1.48,-1.03,1.03,-.6,.6,-.19,.19)
  let best=-Infinity,yaw=base
  for(const angle of angles){
    lens.yaw=base+angle
    const eye=orbit(maze,focus,lens)
    const room=Math.sqrt(distanceSq(eye,focus))
    let score=room-.67*Math.abs(.78-Math.abs(angle))
    if(crowd.length){
      // Keep enough room for the head even if every route is obstructed.
      const minimum=(front?.78:.72)*lens.radius
      score-=Math.min(2.7,.84*room)*obstruction(eye,focus,p,crowd)+6*Math.max(0,minimum-room)
    }
    if(score>best){yaw=lens.yaw;best=score}
  }
  lens.yaw=yaw
  return lens
}
