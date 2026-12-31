import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'

// Measurements in millimetres from the point. Two double-bevel edges
// meet a forged diamond rib and turn back under the swept barbs. Duplicate
// break lines keep the polished edges crisp in the close tracking shot.
const cuts = [
  // half-span, spine setback, edge setback, half-thickness
  [0,0,0,0], [4.8,9.6,9.9,1.87], [11.3,22.5,24.8,3.47],
  [19.2,37.6,44.2,4.98], [27.5,51.6,67.1,5.48], [32.9,60.2,86.3,4.1],
]
const bands = [
  // width, central ridge, forging crease, inner cheek, cutting bevel
  [0,1], [.21,.61], [.31,.51], [.78,.36], [.89,.29], [1,.025],
]
const tones=[0xa7b9c7,0x4a5966,0x738a98,0xb3c5c6,0xe9eff1]

export function forgedPoint(scene:Scene) {
  const positions:number[]=[],uvs:number[]=[],colors:number[]=[],normals:number[]=[],indices:number[]=[]
  function triangle(a:V,b:V,c:V,face:V,rgb:number) {
    const n=V.Cross(c.subtract(a),b.subtract(a))
    if(n.lengthSquared()<1e-12)return
    if(V.Dot(n,face)<0) {
      n.scaleInPlace(-1)
      const next=b;b=c;c=next
    }
    n.normalize()
    const base=positions.length/3
    for(const p of [a,b,c]) {
      positions.push(.001*p.x,.001*p.y,.001*p.z)
      normals.push(n.x,n.y,n.z)
      uvs.push(8.5+p.x*.0137,-p.z*.0097)
      colors.push((rgb>>16)/255,((rgb>>8)&255)/255,(rgb&255)/255,1)
    }
    indices.push(base,base+1,base+2)
  }
  function quad(a:V,b:V,c:V,d:V,n:V,tint:number){
    triangle(a,b,c,n,tint)
    triangle(c,d,a,n,tint)
  }
  for(const side of [-1,1]){
    const at=(row:number,col:number,upper:number)=>{
      const [half,shaft,beard,h]=cuts[row], [s,k]=bands[col]
      return new V(side*half*s,upper*h*k,-(shaft+(beard-shaft)*s*s))
    }
    for(let i=1;i<cuts.length;i++) {
      for(const upper of [-1,1]){
        const n=new V(0,upper,0)
        for(let j=1;j<bands.length;j++)quad(
          at(i-1,j-1,upper),at(i,j-1,upper),at(i,j,upper),at(i-1,j,upper),n,tones[j-1],
        )
      }
      const out=bands.length-1
      quad(at(i-1,out,-1),at(i-1,out,1),at(i,out,1),at(i,out,-1),new V(side,0,0),0xe9e1bf)
    }
    const last=cuts.length-1
    for(let j=1;j<bands.length;j++)quad(
      at(last,j-1,-1),at(last,j-1,1),at(last,j,1),at(last,j,-1),new V(0,0,-1),0x636e74,
    )
  }
  const mesh=new Mesh('forged arrow points',scene)
  const data=new VertexData()
  Object.assign(data,{positions,indices,normals,colors,uvs})
  data.applyToMesh(mesh)
  return mesh
}

/** Local positive Z is the flight direction. The supplied wing controls
 * the roll of the cutting bevels, including on the rotating broken tips. */
export function bladeFrame(dir:V,wing:V) {
  let y=V.Cross(dir,wing)
  if(y.lengthSquared()<1e-9)y=V.Cross(dir,Math.abs(dir.y)>.8?V.Right():V.Up())
  y.normalize()
  const x=V.Cross(y,dir).normalize()
  return Quaternion.RotationQuaternionFromAxis(x,y,dir)
}
