import { DROP_DELAY, MAGNET, VISION } from '../config/balance'
import { hasLineOfSight } from './collision'
import { chimeFlight } from './Courtyard'
import { clamp, distanceSq } from './math'
import type { Actor, Arrow, Crystal, Maze, Vec3 } from './types'

export const maxRecall = 3
const flight = 1.72
const range = VISION*VISION

export function crystalHeight(c:Crystal, time:number) {
  return .68+.058*Math.sin(time*2.4+c.id)
}

/** An arrow has to cross the actual visible volume of a crystal. Measure
 * the entire swept segment up to a wall or victim, not just its endpoints. */
export function touchesGem(a:Vec3,b:Vec3,c:Crystal,time:number){
  const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z
  const x=c.x-a.x,y=crystalHeight(c,time)-a.y,z=c.z-a.z
  const u=clamp((x*dx+.51*y*dy+z*dz)/Math.max(.000001,dx*dx+.51*dy*dy+dz*dz),0,1)
  return (x-u*dx)**2+.51*(y-u*dy)**2+(z-u*dz)**2 <= .382**2
}

/** The charge draws existing shards. It cannot mint XP, claim someone
 * else's pickup, collect around corners, or outlive the shooter. */
export function recall(c:Crystal,owner:Actor,time:number){
  c.pull={id:owner.id,life:owner.deaths,started:time}
}
export function resonate(maze:Maze,gems:Crystal[],a:Arrow,end:Vec3,owner:Actor,time:number) {
  if (!a.charged || !owner.hp || owner.deaths!==a.life || (a.recalled??0)>=maxRecall)return
  for(const c of gems) {
    if (c.pull || c.value!==1 || (!c.natural&&c.age<DROP_DELAY) || (c.chime&&c.age<chimeFlight))continue
    if(!touchesGem(a,end,c,time))continue
    const d2=distanceSq(owner,c)
    if(d2<MAGNET*MAGNET || d2>range || !hasLineOfSight(maze,owner,c))continue
    recall(c,owner,time)
    a.recalled=(a.recalled??0)+1
    if(a.recalled>=maxRecall)break
  }
}

export function recallTarget(c:Crystal,maze:Maze,actors:Actor[],time:number){
  const link=c.pull
  if (!link)return
  const owner=actors[link.id]
  if(owner?.hp && owner.deaths===link.life && time-link.started<flight &&
    distanceSq(c,owner)<=range && hasLineOfSight(maze,c,owner))return owner
  c.pull=undefined
}

// Project onto the optical axis. This changes the convergence distance
// between camera and bow without auto-tracking or bending the shot.
export function gemPlane(crystals:readonly Crystal[],p:Actor,eye:Vec3,end:Vec3,time:number) {
  const dx=end.x-eye.x,dy=end.y-eye.y,dz=end.z-eye.z
  const l2=dx*dx+dy*dy+dz*dz
  if(l2<.01)return
  let nearest=1
  for(const c of crystals) {
    if(c.pull||c.value!==1||(!c.natural&&c.age<DROP_DELAY)||(c.chime&&c.age<chimeFlight))continue
    const d2=distanceSq(p,c)
    if(d2<=MAGNET*MAGNET || d2>range)continue
    const x=c.x-eye.x,y=crystalHeight(c,time)-eye.y,z=c.z-eye.z
    const u=(x*dx+y*dy+z*dz)/l2
    if(u<=0||u>=nearest||(c.x-p.x)*dx+(c.z-p.z)*dz<=0)continue
    if((x-u*dx)**2+(z-u*dz)**2+.43*(y-u*dy)**2<=.215**2)nearest=u
  }
  if(nearest<1)return {x:eye.x+dx*nearest,y:eye.y+dy*nearest,z:eye.z+dz*nearest}
}
