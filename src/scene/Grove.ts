import type { Scene } from '@babylonjs/core/scene'
import { Vector3 as V, Quaternion } from '@babylonjs/core/Maths/math.vector'
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Batch } from './Batch'
import type { Lighting } from './Lighting'
import { WALL_HEIGHT } from '../config/balance'
import { distanceSq, rng } from '../core/math'
import type { Rng, Vec3 } from '../core/types'
import type { Face } from '../core/Courtyard'

type Branches = { wood: Pick<Batch,'link'>; leaves: Pick<Batch,'add'|'slot'> }
const turn=2*Math.PI
const bark=[0x55392b,0x382728,0x533b2e,0x453430]
const russet=[0xf5885e,0xe59065,0xfa653a,0xde6a57,0xff9673]
const copper=[0xe7a667,0xffc480,0xf0c596,0xe3aa95,0xd79972]
const palette=(colors:number[],random:Rng)=>colors[Math.floor(random()*colors.length)]
const rotate=Quaternion.RotationYawPitchRoll

// The same leaf atlas as the floor litter. Each leaf is hinged along its
// midrib. Orientation, folding and size change at each lateral bud.
function shoot(scene:Scene) {
  const random = rng(0xaa153b)
  const p:number[]=[], uv:number[]=[], idx:number[]=[], normals:number[]=[]
  for(let j=0;j<7;j++){
    const angle=turn*j*.382
    const u=.14+j*.128
    const reach=.42-.22*u
    const startX=Math.cos(angle)*reach,startY=.25*Math.sin(angle)*reach
    for(let i=0;i<8;i++){
      const progress=.17+i/9
      const yaw = (i%2?1:-1)*(.49+random()*.89)+Math.cos(angle)*.74
      const pitch=.11+random()*.96
      const roll=.94*Math.sin(7*yaw)+.7*(random()-.5)
      const q=rotate(yaw,pitch,roll)
      const tip=new V(startX*progress,startY*progress-.122*progress**2,u+.234*progress)
      const size=.115+.133*random()
      const k=p.length/3
      for(let n=0;n<3;n++) {
        const x=n*.5-.5
        for(const v of [0,1]){
          const pos=new V(x*size,-(.53*x*x+.052*v)*size,v*size*1.1)
          pos.rotateByQuaternionToRef(q,pos)
          p.push(pos.x+tip.x,pos.y+tip.y,pos.z+tip.z)
          uv.push(n*.5,v)
        }
      }
      idx.push(k,k+2,k+1,k+1,k+2,k+3, k+2,k+4,k+3,k+3,k+4,k+5)
    }
  }
  VertexData.ComputeNormals(p,idx,normals)
  const mesh=new Mesh('maple crowns',scene),data=new VertexData()
  Object.assign(data,{positions:p,indices:idx,normals,uvs:uv})
  data.applyToMesh(mesh)
  return mesh
}

function tree(face:Face,parts:Branches,random:Rng,large:boolean){
  const {wood,leaves}=parts
  const base=face.point((random()-.5)*1.13,WALL_HEIGHT-.18,-.71-random()*.63)
  const color=palette(bark,random)
  const size=(large?1.1:.76)*(.89+random()*.31)
  const bare=random()<.094&&!large
  const pigment=random()<.55?russet:copper
  leaves.slot=pigment===russet?2:3
  const vector=(a:number,e:number,r:number)=>new V(Math.sin(a)*Math.cos(e)*r,Math.sin(e)*r,Math.cos(a)*Math.cos(e)*r)
  const link=(a:V,b:V,r:number,tint=color)=>{
    const span=b.subtract(a)
    // Bury each tapered joint in its parent. The overlapping fibres keep
    // cracks out of the moon silhouette when the camera passes underneath.
    wood.link(a.subtract(span.scale(.089)),b.add(span.scale(.046)),r,tint)
  }
  const trunk=new V(base.x,base.y,base.z)
  for(let j=0;j<6;j++){
    const yaw=turn*j/6
    const tip=trunk.add(vector(yaw,-.117,.58*size))
    link(trunk.add(vector(0,1.57,.45*size)),tip,.188*size)
  }
  const angle=face.yaw+random()*1.7-.85
  const knee=trunk.add(vector(angle,1.14,1.17*size))
  const fork=knee.add(vector(angle+2.17,1.36,.68*size))
  link(trunk,knee,.415*size)
  link(knee,fork,.318*size)
  const branches=large?9:7
  for(let j=0;j<branches;j++){
    const turnAngle=angle+2.39996*j+.42*random()
    const up=j/(branches-1)
    const yaw=turnAngle+.24*(random()-.5)
    const start=V.Lerp(knee,fork,up)
    const lead=.09+up*1.09
    const length=size*(1.39+random()*.68)
    const elbow=start.add(vector(yaw,lead,length*.43))
    const outside=elbow.add(vector(yaw+.66*random()-.33,lead+.46,length*.44))
    link(start,elbow,.188*size)
    link(elbow,outside,.12*size)
    for(const side of [-1,1]){
      const a=yaw+side*(.25+.66*random())
      const b=outside.add(vector(a,lead+.11*random(),length*.41))
      link(outside,b,.066*size)
      for(let k=-1;k<=1;k++){
        const direction=a+k*.88+.19*random()
        const tilt=.11+.67*up+.52*random()
        const tail=b.add(vector(direction,tilt,.588*size))
        link(b,tail,.028*size)
        if(bare||random()>.96) continue
        const scale=size*(.63+.53*random())
        leaves.add(V.Lerp(b,tail,.14),scale*1.34,scale,scale,
          palette(pigment,random),rotate(direction,.21-tilt,random()*.86-.43))
        for (const sign of [-1,1]) {
          const tip=rotate(direction+sign*.65,.41-tilt,sign*.37)
          link(V.Lerp(b,tail,.36),tail.add(new V(0,0,.29*scale).applyRotationQuaternionInPlace(tip)),.012*size)
        }
      }
    }
  }
}

/** Grow in broken parapets, never in walkable squares. Prefer light wells,
 * damp piers at the edge of a plaza and one side of the opening vista. */
export function grove(scene:Scene, light:Lighting, faces:Face[], taken:Set<number>,seed:number){
  const random=rng(seed^0x719da)
  const wood=new Batch(CreateCylinder('cracked trunks',{height:1,diameterTop:.58,diameterBottom:1,
    tessellation:6,cap:Mesh.NO_CAP},scene),light.surface('wood'),4096)
  wood.slot = 2
  const leaves=new Batch(shoot(scene),light.surface('foliage'),1024)
  const plots:Vec3[]=[]
  const choices=[]
  const start=light.spawn,dx=Math.sin(start.yaw),dz=Math.cos(start.yaw)
  for(const f of faces){
    const p=f.point(0,0,-.76)
    const x=p.x-start.x,z=p.z-start.z
    const depth=x*dx+z*dz
    const side=x*dz-z*dx-.86
    if(depth>0 && depth<30 && (Math.abs(side+.31*(depth+4))<3.7 || Math.abs(side-.16*(depth+4))<3.56))continue
    if(taken.has(f.wall) && f.plaza>=0)continue
    const lit=light.lamps.some(l=>distanceSq(l,p)<9)
    const first=depth>=2 && depth<=13 && Math.abs(side)>4 && Math.abs(side)<9
    const weight=random()-(first?1.36:0)-(lit?.57:0)-(f.plaza>=0?.39:0)+(taken.has(f.wall)?.6:0)
    choices.push({f,p,weight,first})
  }
  choices.sort((a,b)=>a.weight-b.weight)
  for(const {f,p,first} of choices){
    if(plots.some(q=>distanceSq(p,q)<11.7**2)) continue
    plots.push(p)
    tree(f,{wood,leaves},random,first||f.plaza>=0)
    if(plots.length>=19)break
  }
  for (const b of [wood,leaves]){
    b.flush()
    light.cast(b.mesh)
  }
  return [wood,leaves]
}
