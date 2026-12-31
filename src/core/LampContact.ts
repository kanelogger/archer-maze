import { ARROW_RADIUS } from '../config/balance'
import type { GameEvent, Vec3 } from './types'

// The lamp, its light probe and its gilded cage share the same wall-local
// frame in Ruins. The probe projects a little farther into the passage.
export const lampMount = {
  width:.168, height:.87, rise:.07, emitterDepth:.42,
  glassDepth:.119, glassRadius:.0755, glassHeight:.329,
}

export interface LampSite {
  id:number
  slot:number
  probe:Vec3
  site:Vec3
  normal:Vec3
}

export function lanternSite(id:number,probe:Vec3,slot:number):LampSite {
  const side=slot&3
  const normal={x:side===1?1:side===3?-1:0,y:0,z:side===0?1:side===2?-1:0}
  const d=lampMount.emitterDepth-lampMount.glassDepth
  return {id,slot,probe,normal,site:{x:probe.x-d*normal.x,y:probe.y,z:probe.z-d*normal.z}}
}

/** Only the last chord of a fully drawn arrow that actually hit this
 * wall is eligible. Solve the short line through the glass cylinder.
 * The bars and cap survive, and an actor in front still takes the hit. */
export function hitsChimney(site:LampSite,event:GameEvent) {
  if(event.type!=='impact'||event.plaza!==undefined||!event.flight?.charged||!event.incoming)return false
  const {site:c,normal:n}=site
  const p=event.hit??event
  if(p.y===undefined)return false
  const v=event.incoming
  const outer=(p.x-c.x)*n.x+(p.z-c.z)*n.z
  if(Math.abs(outer+lampMount.glassDepth-ARROW_RADIUS)>.006)return false
  if(v.x*n.x+v.z*n.z>=-.01)return false
  const x=p.x-c.x,z=p.z-c.z
  const vv=v.x*v.x+v.z*v.z
  const nearest=-(x*v.x+z*v.z)/vv
  const dx=x+nearest*v.x,dz=z+nearest*v.z
  const chord=lampMount.glassRadius**2-dx*dx-dz*dz
  if(chord<0)return false
  const entry=nearest-Math.sqrt(chord/vv)
  if(entry < -.022 || entry > .009)return false
  const height=p.y+entry*v.y
  return Math.abs(height-c.y)<=lampMount.glassHeight*.5
}
