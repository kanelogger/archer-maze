import { Vector2,Vector3 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight,wallFraction } from '../core/collision'
import { clamp } from '../core/math'
import { fieldSize,sampleStep } from '../core/StoneSurface'
import type { Maze,Vec3 } from '../core/types'

const meters=new WeakMap<Scene,LightMeter>()
const forward=Vector3.Forward()
const angles=[[0,0,5],[-.52,0,2],[.52,0,2],[0,-.36,2],[0,.36,2],
  [-.29,.27,1],[.29,.27,1],[-.29,-.27,1],[.29,-.27,1]] as const

/** Linear and display-space gains for one lens, never shared between
 * the live game and the cameras of two simultaneous takes. */
export function meterFor(scene:Scene) {
  let meter=meters.get(scene)
  if(!meter)meters.set(scene,meter=new LightMeter())
  return meter
}

// Approximate the luminance distribution using the existing irradiance
// survey. A wall or floor limits each ray. Ignore tiny occluded or off-axis
// highlights, and never read pixels back from the GPU during play.
export function meterStops(maze:Maze,field:Uint8Array,lamps:readonly Vec3[],
  eye:Vec3,view:Vec3,fov:number,moon:number,flash:number) {
  const width=Math.tan(fov*.5)
  const span=Math.max(.0001,Math.hypot(view.x,view.z))
  const rightX=view.z/span, rightZ=-view.x/span
  let total=0
  for(const [x,y,w] of angles) {
    const dx=view.x+width*(x*rightX+y*view.y*rightZ)
    const dz=view.z+width*(x*rightZ-y*view.y*rightX)
    const dy=view.y+width*y*span
    const reach=dy<-.001?Math.min(13,eye.y/-dy):13
    const wall=wallFraction(maze,eye,dx*reach,dz*reach)
    const distance=Math.max(0,reach*Math.min(1,wall)-.18)
    const a=clamp(Math.floor((eye.x+dx*distance)/sampleStep),0,fieldSize-1)
    const b=clamp(Math.floor((eye.z+dz*distance)/sampleStep),0,fieldSize-1)
    const i=(a+b*fieldSize)*4
    const sky=clamp((eye.y+distance*dy-WALL_HEIGHT+.12)/1.4,0,1)
    const indirect=(.17*field[i]+.085*moon*field[i+1]+.26*field[i+2])/255
    const light=.087+indirect+.23*sky*moon
    total+=w*Math.log2(Math.max(.084,light))
  }
  const fieldLight=Math.pow(2,total/17)
  let hot=0
  for(const a of lamps) {
    const x=a.x-eye.x,y=a.y-eye.y,z=a.z-eye.z,d2=x*x+y*y+z*z
    if(d2>95||d2<.005)continue
    const front=(x*view.x+y*view.y+z*view.z)/Math.sqrt(d2)
    if(front<.48)continue
    const fill=clamp(1-(1-front)/(.17+width*.64),0,1)
    if(fill>.001 && hasLineOfSight(maze,eye,a))hot+=fill*fill/(1+.22*d2)
  }
  const response=fieldLight+.224*Math.min(1.5,hot)+.13*flash
  return clamp(.47*Math.log2(.267/response),-.267,.294)
}

export class LightMeter {
  readonly gain=new Vector2(1,1)
  private last=-1
  private value=0
  private readonly direction=new Vector3()
  private readonly origin=new Vector3()
  private readonly view=new Vector3()
  reset(){this.last=-1}

  update(scene:Scene,maze:Maze,field:Uint8Array,lamps:readonly Vec3[],t:number,moon:number,flash:number) {
    const camera=scene.activeCamera
    if(!camera)return
    const eye=camera.position
    camera.getDirectionToRef(forward,this.view)
    const dt=t-this.last
    // Repeat renders at one tick are common in the camera room. A new
    // still can be metered immediately. A running take adapts over time.
    const stationary=dt===0
    if(stationary&&Vector3.DistanceSquared(eye,this.origin)<.0004&&
      Vector3.Dot(this.view,this.direction)>.9999)return
    const goal=meterStops(maze,field,lamps,eye,this.view,camera.fov,moon,flash)
    const cut=this.last<0||dt<0||dt>.26||Vector3.DistanceSquared(eye,this.origin)>9||
      Vector3.Dot(this.view,this.direction)<.32
    this.last=t
    this.origin.copyFrom(eye)
    this.direction.copyFrom(this.view)
    this.adapt(goal,dt,cut)
  }

  adapt(goal:number,dt:number,cut=false) {
    if(cut||dt<=0)this.value=goal
    else this.value+=(goal-this.value)*(1-Math.exp(-dt/(goal<this.value?.235:.76)))
    this.gain.set(2**this.value,2**(this.value/2.2))
  }
}
