import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { hitsChimney, lanternSite, type LampSite } from '../core/LampContact'
import { clamp } from '../core/math'
import type { GameEvent, Vec3 } from '../core/types'

export { hitsChimney, lanternSite, lampMount, type LampSite } from '../core/LampContact'

export interface FallenLamp {
  id:number
  at:number
  site:Vec3
  normal:Vec3
  speed:number
}
type MountBuffers={
  bulbs:Mesh; matrices:Float32Array; walls:Mesh; fixtures:Float32Array
  originals:Float32Array; codes:Float32Array
}

/** One physical set of fixtures per scene. A replay takes immutable
 * snapshots of only the casualties. An unbroken match stores no rows.
 * Removing a glass instance also removes its glow and shadow geometry. */
export class Lanterns {
  readonly sites:LampSite[]=[]
  private readonly missing=new Set<number>()
  private buffers?:MountBuffers
  private broken:readonly FallenLamp[]=[]
  revision=0
  get fallen(){return this.broken}

  constructor(private lit:Vec3[]) {}

  register(probe:Vec3,slot:number) {
    this.sites.push(lanternSite(this.sites.length,probe,slot))
  }

  bind(walls:Mesh,fixtures:Float32Array,bulbs:{mesh:Mesh;matrices:Float32Array}) {
    if(this.sites.length!==this.lit.length || bulbs.mesh.thinInstanceCount!==this.sites.length)
      throw Error('Lantern fixtures do not match their light sources')
    this.buffers={
      walls,fixtures,bulbs:bulbs.mesh,matrices:bulbs.matrices,
      codes:fixtures.slice(), originals:bulbs.matrices.slice(0,this.sites.length*16),
    }
  }

  litAt(id:number) {return !this.missing.has(id)}

  query(e:GameEvent) {
    if(e.type!=='impact'||!e.flight?.charged)return
    for(const site of this.sites) {
      if(Math.abs(e.x-site.site.x)>.17||Math.abs(e.z-site.site.z)>.17)continue
      if(this.litAt(site.id)&&hitsChimney(site,e))return site
    }
  }

  strike(e:GameEvent,time:number) {
    const site=this.query(e)
    if(!site)return
    const v=e.incoming!
    const broken={id:site.id,at:time,site:site.site,normal:site.normal,speed:Math.hypot(v.x,v.y,v.z)}
    this.replace([...this.broken,broken])
    return broken
  }

  resetFilm(state?:readonly FallenLamp[]) {
    if(!state?.length&&!this.broken.length)return
    if(state!==this.broken)this.replace(state??[])
  }

  private replace(broken:readonly FallenLamp[]) {
    this.broken=broken
    this.missing.clear()
    this.lit.length=0
    const b=this.buffers
    if(b) {
      b.matrices.set(b.originals)
      b.fixtures.set(b.codes)
    }
    for(const loss of broken) {
      this.missing.add(loss.id)
      if(!b)continue
      const i=loss.id*16
      // Zero the three basis vectors. Leave the translation valid so
      // the degenerate cylinder never spans the camera or world origin.
      b.matrices.fill(0,i,i+12)
      b.fixtures[this.sites[loss.id].slot]=0
    }
    for(const s of this.sites)if(this.litAt(s.id))this.lit.push(s.probe)
    if(b) {
      b.bulbs.thinInstanceBufferUpdated('matrix')
      b.walls.thinInstanceBufferUpdated('fixtures')
    }
    this.revision++
  }
}

/** Relative heat left on the wick. No timer or accumulation on pause. */
export function afterglow(age:number) {
  if(age<0||age>=1.4)return 0
  return clamp(1-age/1.4,0,1)**2*Math.exp(-3.5*age)
}
