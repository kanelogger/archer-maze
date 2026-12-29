import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE } from '../config/balance'
import { lightning } from '../core/Weather'
import { rng } from '../core/math'
import type { Vec3 } from '../core/types'

export interface Channel {
  start: Vec3
  end: Vec3
  strike: number
  energy: number
  branch: number
}

// Recursively subdivide a conductive path. Branches leave existing joints,
// retain part of their parent's direction and thin until lost in the cloud.
export function channels() {
  const middle=SIZE*CELL*.5
  const arcs:Channel[]=[]
  const random=rng(0x77827b)
  for(const [strike,bolt] of lightning.entries()){
    const r=bolt.range
    const position=(bearing:number,h:number,range:number)=>({
      x:middle+Math.sin(bearing)*range, z:middle+Math.cos(bearing)*range, y:r*h,
    })
    const upper=position(bolt.yaw+(random()-.5)*.25,.64,r*.86)
    const lower=position(bolt.yaw,.054,r)
    function path(a:Vec3,b:Vec3,energy:number,depth:number,branch:number) {
      if(!depth){
        arcs.push({start:a,end:b,energy,strike,branch})
        return
      }
      const width=Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
      const jitter=()=>width*(random()-.5)
      const q={
        x:.5*(a.x+b.x)+.34*jitter(),y:.5*(a.y+b.y)+.21*jitter(),z:.5*(a.z+b.z)+.36*jitter()
      }
      path(a,q,energy,depth-1,branch)
      path(q,b,energy,depth-1,branch)
      if(branch>=2 || depth<3 || depth>7 || random()>.235)return
      const s=1.48*(random()>.5?1:-1)
      const length=width*(.3+.64*random())
      const end={
        x:q.x+length*(s*Math.cos(bolt.yaw)+.42*random()),
        y:q.y-length*(.32+.76*random()),z:q.z-length*(s*Math.sin(bolt.yaw)+.63*random()),
      }
      path(q,end,energy*(.35+.24*random()),Math.min(depth,5),branch+1)
    }
    path(upper,lower,.86+.14*random(),8,0)
  }
  return arcs
}

const vertexSource=`
precision highp float;
attribute vec3 position, stepAlong;
attribute vec4 discharge;
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform float seconds;
varying vec3 exposure;
void main(){
  float age=seconds-discharge.x;
  if(age<0. || age>.43){
    gl_Position=vec4(-2.,-2.,-2.,1.);
    return;
  }
  vec3 ray=position-cameraPosition;
  vec3 side=normalize(cross(ray,stepAlong));
  float h=ray.y/discharge.w;
  float rise=smoothstep(.0,.046,age+.02*h);
  float strength=rise*exp(-max(0.,age-.061)*13.);
  strength*=smoothstep(.075,.205,h)*(1.-smoothstep(.365,.62,h));
  vec3 offset=side*discharge.z*discharge.w*.006;
  vec3 p=cameraPosition+normalize(ray+offset)*136.;
  exposure=vec3(discharge.z,strength*discharge.y,h);
  gl_Position=viewProjection*vec4(p,1.);
}`
const fragmentSource=`
precision highp float;
varying vec3 exposure;
void main(){
  float edge=abs(exposure.x);
  float width=clamp(fwidth(exposure.x),.015,.78);
  float channel=(1.-smoothstep(.035,.078+width,edge))*min(1.,.22/width);
  float diffusion=.27*exp2(-9.*edge*edge);
  vec3 hue=vec3(.56,.71,1.)*diffusion+vec3(.93,.96,1.)*channel;
  gl_FragColor=vec4(hue,exposure.y);
}`

/** The mesh has a fixed memory budget. Its six irregular discharges share
 * directions with the change in ground illumination and delayed thunder. */
export function highCloud(scene:Scene,clock:()=>number) {
  const v:number[]=[],indices:number[]=[],tangent:number[]=[],state:number[]=[]
  for(const {start,end,energy,strike} of channels()){
    const bolt=lightning[strike]
    const i=v.length/3
    for(const p of [start,end]){
      for(const side of [-1,1]){
        v.push(p.x,p.y,p.z)
        tangent.push(end.x-start.x,end.y-start.y,end.z-start.z)
        state.push(bolt.time,energy*bolt.strength,side,bolt.range)
      }
    }
    indices.push(i,i+1,i+2,i+2,i+1,i+3)
  }
  const mesh=new Mesh('storm channels',scene)
  const data=new VertexData()
  data.positions=v
  data.indices=indices
  data.applyToMesh(mesh)
  mesh.setVerticesData('stepAlong',tangent,false,3)
  mesh.setVerticesData('discharge',state,false,4)
  const material=new ShaderMaterial('lightning',scene,{vertexSource,fragmentSource},{
    attributes:['position','stepAlong','discharge'],uniforms:['viewProjection','cameraPosition','seconds'],
    needAlphaBlending:true,
  })
  material.alphaMode=Constants.ALPHA_ADD
  material.backFaceCulling=false
  material.disableDepthWrite=true
  mesh.material=material
  mesh.alphaIndex=-2
  mesh.isPickable=false
  mesh.alwaysSelectAsActiveMesh=true
  scene.onBeforeRenderObservable.add(()=>{
    const time=clock()
    material.setFloat('seconds',time)
    mesh.setEnabled(time===0 || lightning.some(b=>time>=b.time && time<b.time+.43))
  })
}
