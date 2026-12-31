import { meterFor } from './LightMeter'
import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import type { SoundEngine } from '../audio/SoundEngine'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, forward } from '../core/math'
import type { Vec2, Vec3 } from '../core/types'
import { weatherAt } from '../core/Weather'
import { wetnessAt } from '../core/StoneSurface'
import type { CarvingSite } from './Carvings'
import type { Rain } from './Rain'
import type { Lighting } from './Lighting'
import { lunarShadow, spectrum } from './Eclipse'

const speedY = .21
const flight = (height: number) => (Math.sqrt(speedY**2 + 19.6*height)-speedY)/9.8
const limit = 3
const segments = 36
const sides = 6

// Water stored behind the walls keeps flowing when the shower has passed.
export function outflow(time: number) {
  const weather = weatherAt(time)
  return clamp(.21 + .92*(weather.wet-.54) + .45*weather.rain, .16, 1)
}

export function catchment(sites: CarvingSite[]) {
  return sites.filter(s => s.kind === 'lion').map(s => {
    const mouth = {
      x: s.position.x + .084 * Math.sin(s.face.yaw),
      y: s.position.y + .205*s.scale[1],
      z: s.position.z + .084 * Math.cos(s.face.yaw),
    }
    const axis = forward(s.face.yaw)
    return {mouth, axis, span: flight(mouth.y), pool:{...mouth,y:0}, sector:s.face.cell}
  })
}
type Outlet = ReturnType<typeof catchment>[number]
export function settleStream(outlet: Outlet, flow: number) {
  const d = outlet.span*(.65+flow*.67)
  outlet.pool.x = outlet.mouth.x + outlet.axis.x*d
  outlet.pool.z = outlet.mouth.z + outlet.axis.z*d
}

// Each cross-section follows ballistic time, not distance. Conservation
// of flow narrows the jet as it accelerates. A pair of broken, finer
// threads separates off the sides and reunites in the same splash.
const vertexSource = `
precision highp float;
attribute vec3 position, normal;
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform vec4 nozzles[3], paths[3];
uniform float seconds;
varying vec3 p,n;
varying vec3 state;
void main() {
  int index=int(position.x);
  vec4 start=nozzles[index], jet=paths[index];
  if(start.w<=0.){
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  float u=position.y;
  float strand=position.z;
  vec2 right=vec2(jet.y,-jet.x);
  float t=u*jet.z;
  float speed=.65+.67*jet.w;
  vec2 d=jet.xy*speed;
  float phase=seconds-t+start.x;
  float pulse=.68*sin(phase*42.)+.32*sin(phase*71.);
  float width=(.009+.015*jet.w)*sqrt(speed/length(vec3(speed,.21+9.8*t,0.)));
  vec3 axis=normalize(vec3(d.x,-.21-9.8*t,d.y));
  vec3 U=vec3(right.x,0.,right.y);
  vec3 V=cross(axis,U);
  float jitter=.57*sin(phase*31.)+.43*cos(phase*63.);
  n=normalize(normal.x*U+normal.y*V+axis*(.15*pulse+.061*jitter));
  p=start.xyz+vec3(d.x,-.21-4.9*t,d.y)*t;
  p+=U*(u*.007*jitter+strand*u*(.014+.039*abs(pulse)))+V*(.004*u*pulse);
  p+=n*width*(1.+.15*pulse)*mix(1.,.29,abs(strand));
  state=vec3(phase+strand,abs(strand),jet.w);
  gl_Position=viewProjection*vec4(p,1.);
}`
const fragmentSource = `
precision highp float;
uniform vec3 cameraPosition,moon;
uniform float flash;
uniform vec2 exposureGain;
${spectrum}
varying vec3 p,n,state;
void main() {
  float distanceToEye=length(cameraPosition-p);
  vec3 V=normalize(cameraPosition-p);
  vec3 R=reflect(-V,normalize(n));
  float sky=smoothstep(-.36,.81,R.y);
  float fleck=pow(max(dot(R,moon),0.),35.);
  float head=.55+.27*sin(state.x*118.)+.18*cos(state.x*87.);
  float coverage=mix(.69,smoothstep(.53,.87,head),state.y);
  float fade=1.-smoothstep(6.,13.,distanceToEye);
  vec3 light=mix(vec3(.095,.18,.245),vec3(.72,.86,1.)*sqrt(skySpectrum()),sky)+fleck*.51*moonSpectrum()+flash*.3;
  light+=smoothstep(.78,.97,head)*(1.-smoothstep(.04,.23,p.y))*.38;
  gl_FragColor=vec4(light*exposureGain.y,(.38+.45*head)*coverage*fade*(.68+.32*state.z));
}`

function waterMesh(scene: Scene) {
  const positions:number[]=[], normals:number[]=[],indices:number[]=[]
  for (let site=0;site<limit;site++) {
    for (const strand of [0,1,-1]) {
      for (let j=0;j<=segments;j++) {
        for (let side=0;side<sides;side++) {
          const a=side*Math.PI*2/sides
          positions.push(site,j/segments,strand)
          normals.push(Math.sin(a),Math.cos(a),0)
          if(!j) continue
          const i=positions.length/3-1, k=side+1<sides ? i+1 : i-side
          indices.push(i-sides,k-sides,i,i,k-sides,k)
        }
      }
    }
  }
  const mesh=new Mesh('rainwater spouts',scene)
  const data=new VertexData()
  Object.assign(data,{positions,normals,indices})
  data.applyToMesh(mesh)
  const mat=new ShaderMaterial('flowing water',scene,{vertexSource,fragmentSource},{
    attributes:['position','normal'],uniforms:['viewProjection','cameraPosition','moon','seconds','nozzles','paths','flash'],
    needAlphaBlending:true,
  })
  mat.disableDepthWrite=true
  mat.backFaceCulling=false
  mat.alphaMode=Constants.ALPHA_COMBINE
  mesh.material=mat
  mesh.alwaysSelectAsActiveMesh=true
  mesh.isPickable=false
  return {mesh,mat}
}

export class Fountains {
  readonly outlets
  private readonly sources: Vec3[]
  private readonly water
  private readonly origins=new Array<number>(4*limit).fill(0)
  private readonly jets=new Array<number>(4*limit).fill(0)
  private readonly basins=new Array<number>(4*limit).fill(0)

  constructor(private scene: Scene, private game: GameSimulation, private light: Lighting, sites: CarvingSite[]) {
    this.outlets=catchment(sites)
    this.sources=this.outlets.map(s=>s.pool)
    this.water=waterMesh(scene)
    this.water.mat.setVector3('moon',light.moon)
    this.water.mat.setVector4('lunarShadow',lunarShadow(scene))
    this.water.mat.setVector2('exposureGain',meterFor(scene).gain)
    this.light.surface('paving').setArray4('basins',this.basins)
    for(const outlet of this.outlets)settleStream(outlet,outflow(game.time))
  }

  depth(at: Vec2, wet: number) {
    let depth=wetnessAt(at.x,at.z,wet)
    for(const p of this.sources){
      const d2=distanceSq(at,p)
      if(d2<.64)depth=Math.max(depth,1-d2/.64)
    }
    return depth
  }

  step(rain: Rain,sound?:SoundEngine) {
    const {tick,time}=this.game
    const flow=outflow(time)
    const eye=this.scene.activeCamera!.position
    for(const outlet of this.outlets){
      const {sector,pool,axis}=outlet
      settleStream(outlet,flow)
      if((tick+sector)%13 || distanceSq(eye,pool)>10**2)continue
      const strength=.29+.25*flow+.053*Math.sin(time*11+sector)
      rain.splash(pool,time,strength,axis.x*1.34,axis.z*1.34)
    }
    sound?.fountain?.(this.sources,flow)
  }

  render(time: number) {
    const eye=this.scene.activeCamera!.position
    const flow=outflow(time)
    let slot=0
    this.origins.fill(0)
    this.basins.fill(0)
    for(const {mouth,axis,span,pool} of this.outlets){
      if(distanceSq(eye,pool)>13.8**2)continue
      const i=4*slot
      this.origins[i]=mouth.x
      this.origins[i+1]=mouth.y
      this.origins[i+2]=mouth.z
      this.origins[i+3]=1
      this.jets[i]=axis.x
      this.jets[i+1]=axis.z
      this.jets[i+2]=span
      this.jets[i+3]=flow
      this.basins[i]=pool.x
      this.basins[i+1]=pool.z
      this.basins[i+2]=flow
      this.basins[i+3]=1
      if(++slot===limit)break
    }
    const {mesh,mat}=this.water
    mesh.setEnabled(slot>0)
    if(!slot)return
    mat.setFloat('seconds',time)
    mat.setFloat('flash',weatherAt(time).flash)
    mat.setArray4('nozzles',this.origins)
    mat.setArray4('paths',this.jets)
  }
}
