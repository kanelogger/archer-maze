import { distanceSq } from '../core/math'
import type { Actor, Vec2, Vec3 } from '../core/types'

// World-space samples of the final articulated silhouette. First head,
// chest and belt, then left/right pairs of hips, knees, ankles, shoulders,
// elbows and wrists. Radii include the outer garment and scuffed boots.
const radii=[.137,.203,.169,.106,.106,.081,.081,.077,.077,.124,.124,.082,.082,.061,.061]
const jointCount=radii.length
const complete=(1<<jointCount)-1
const detailed=3
const reach=10

/** The closest three complete poses can cast articulated shadows. Distant
 * people continue to cast the inexpensive silhouette. Compact the rows
 * before the upload, never point a shader at the previous frame's limbs. */
export class LampPose {
  private readonly joints=new Float32Array(8*jointCount*3)
  private readonly masks=new Uint16Array(8)
  private readonly ids=new Int8Array(detailed)
  private readonly order=new Float32Array(detailed)
  readonly starts=new Array<number>(8).fill(-1)
  readonly packed=new Array<number>(detailed*jointCount*4).fill(0)

  joint(id:number,joint:number,p:Vec3) {
    const i=(id*jointCount+joint)*3
    this.joints[i]=p.x
    this.joints[i+1]=p.y
    this.joints[i+2]=p.z
    this.masks[id]|=1<<joint
  }

  reset() {
    this.masks.fill(0)
    this.starts.fill(-1)
  }

  pack(actors:readonly Actor[],eye:Vec2) {
    const {ids,order,masks,starts,packed,joints}=this
    ids.fill(-1)
    order.fill(reach*reach)
    for(const a of actors){
      if(!a.hp || masks[a.id]!==complete)continue
      const d=distanceSq(a,eye)
      if(d>=order[detailed-1])continue
      let j=detailed-1
      while(j>0 && d<order[j-1]){
        order[j]=order[j-1]
        ids[j]=ids[j-1]
        j--
      }
      order[j]=d
      ids[j]=a.id
    }
    this.reset()
    let cursor=0
    for(const id of ids) {
      if(id<0)break
      starts[id]=cursor/4
      let offset=id*jointCount*3
      for(let j=0;j<jointCount;j++){
        packed[cursor++]=joints[offset++]
        packed[cursor++]=joints[offset++]
        packed[cursor++]=joints[offset++]
        packed[cursor++]=radii[j]*actors[id].scale
      }
    }
    for(let i=cursor+11;i<packed.length;i+=jointCount*4)packed[i]=0
    return cursor
  }
}
