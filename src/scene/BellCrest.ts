import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import type { SoundEngine } from '../audio/SoundEngine'
import { STEP } from '../config/balance'
import { waveDelay, waveDuration, waveHeight, waveRadius } from '../core/BellWave'
import type { GameSimulation } from '../core/GameSimulation'
import { distanceSq, rng } from '../core/math'
import type { GameEvent, Vec2 } from '../core/types'
import { weatherAt } from '../core/Weather'
import { Batch } from './Batch'
import type { GroundCover } from './GroundCover'
import type { ArrowRemains } from './Arrowcraft'
import type { Lighting } from './Lighting'

const colours = [0xffae45, 0x48ffc9, 0xc693ff]
const tau = Math.PI*2
const decay = .34
const maxRipples = 4

// A flight attaches its shock to a point on the expanding surface. Store
// where that meridian ends, so the ring follows the same patch of air and
// not a projected pixel. Both sides of the shell can intercept a shot.
export function fractureSite(centre: Vec2, hit: GameEvent, born: number) {
  if(hit.y===undefined || hit.type!=='shatter')return
  const dx=hit.x-centre.x, dz=hit.z-centre.z
  const span=Math.hypot(dx,dz,hit.y*waveRadius/waveHeight)
  if(span<1e-5 || span>waveRadius+.001)return
  const u=waveRadius/span
  return {x:centre.x+dx*u,y:hit.y*u,z:centre.z+dz*u,born,plaza:hit.plaza}
}

// A translucent, refractive-looking shell identifies the *surface* that
// intercepts a shot. At rest its vertices match the collision ellipsoid.
// The fine streaks refract only within the surface and never warp the HUD.
const vertexSource = `
precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform vec4 cracks[${maxRipples}];
varying vec3 unit, eye, dye;
varying vec3 rest, centre;
varying float age;
void main(){
  #include<instancesVertex>
  vec3 p = (finalWorld*vec4(position,1.)).xyz;
  unit=position;
  dye=instanceColor.rgb;
  age=instanceColor.a;
  rest=p;
  centre=finalWorld[3].xyz;
  float pinch=0.;
  for(int i=0;i<${maxRipples};i++) {
    vec4 site=cracks[i];
    if(site.w<0.)break;
    if(distance(centre.xz,site.xz)>6.12)continue;
    vec3 delta=p-mix(centre,site.xyz,min(1.,age));
    pinch+=.118*exp2(-6.*dot(delta,delta)-13.*site.w);
  }
  // Displace the bright skin only. This fast stress relaxation never
  // changes the radius tested by a second, simultaneous arrow.
  p-=normalize(position*vec3(1.,${waveRadius/waveHeight},1.))*pinch;
  eye=cameraPosition-p;
  gl_Position=viewProjection*vec4(p,1.);
}`

const fragmentSource = `
precision highp float;
varying vec3 unit,eye,dye;
varying vec3 rest, centre;
uniform vec4 cracks[${maxRipples}];
varying float age;
uniform vec2 viewSize;
float squared(float x){return x*x;}
void main(){
  vec3 q=normalize(unit);
  vec3 normal=normalize(q*vec3(1.,${waveRadius/waveHeight},1.));
  float cosine=abs(dot(normal,normalize(eye)));
  float rim=pow(max(0.,1.-cosine),3.);
  float a=atan(q.z,q.x+.000001);
  float h=max(0.,q.y);
  float wave=a*12.+h*3.-age*2.1;
  float vein=h+.046*sin(wave)+.017*sin(3.*wave+age*18.);
  float brass=exp2(-squared(vein*26.-3.6));
  float echoes=exp2(-squared(vein*72.-15.));
  float lacing=pow(.5+.5*cos(24.*a+9.4*h),16.)*exp2(-3.5*h);
  float tension=pow(.5+.5*cos(24.*a-11.*h+age*3.),23.)*(1.-h);
  float foot=exp2(-h*10.);
  float energy=(.023+.11*foot+.35*rim+.16*brass+.27*echoes+.22*lacing+.18*tension);
  float edge=smoothstep(.0,.09,age)*(1.-smoothstep(.85,1.,age));
  float centreDistance=length((gl_FragCoord.xy-viewSize*.5)/viewSize.y);
  float visible=smoothstep(.05,1.18,length(eye))*(.31+.69*smoothstep(.025,.29,centreDistance));
  vec3 light=mix(dye,vec3(1.),min(.83,.21*brass+.28*rim+.41*echoes+.16*lacing));
  float wake=0.;
  for(int i=0;i<${maxRipples};i++) {
    vec4 site=cracks[i];
    if(site.w<0.)break;
    if(distance(centre.xz,site.xz)>6.12)continue;
    float t=site.w;
    vec3 delta=rest-mix(centre,site.xyz,min(1.,age));
    float d=length(delta);
    float fade=1.-smoothstep(.041,${decay},t);
    float r=.065+3.63*t;
    float radius=d-r;
    // Suppress older filaments under the split. Two moving capillary
    // ridges then carry light out of the silhouette of the shaft.
    energy*=1.-.97*fade*exp2(-1.4*d*d);
    float line=exp2(-squared(radius/.045))+.27*exp2(-squared((radius+.17)/.031));
    float spoke=.57+.43*smoothstep(-.62,.41,sin(33.*delta.x+19.*delta.z+12.*delta.y+7.*t));
    wake+=fade*(.72*line*spoke+.54*exp2(-36.*d*d-34.*t));
  }
  float weight=energy*edge*visible;
  vec3 foam=mix(dye,vec3(1.),.71);
  float flash=wake*smoothstep(.13,.61,length(eye));
  gl_FragColor=vec4((light*weight+foam*flash)/max(.0001,weight+flash),min(1.,weight+flash));
}`

// Instanced once per active square. Break the advancing lip into displaced
// droplets and short radial lines. No particle allocation on a chime.
function ribbons(scene:Scene) {
  const random=rng(0x81b3c89)
  const position:number[]=[], seed:number[]=[], indices:number[]=[]
  for(let i=0;i<1064;i++){
    const theta=random()*tau, phase=random(), speed=random(), size=random()
    for(let j=0;j<4;j++){
      position.push(Math.sin(theta),Math.cos(theta),phase)
      seed.push(j&1,j>>1,speed,size)
    }
    const k=i*4
    indices.push(k,k+1,k+2,k+2,k+1,k+3)
  }
  const mesh=new Mesh('bell spray',scene)
  const data=new VertexData()
  data.positions=position
  data.indices=indices
  data.applyToMesh(mesh)
  mesh.setVerticesData('seed',seed,false,4)
  return mesh
}

const sprayVertex = `
precision highp float;
attribute vec3 position;
attribute vec4 seed;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform float wet;
varying vec2 uv;
varying vec4 paint;
void main(){
  #include<instancesVertex>
  float elapsed=instanceColor.a;
  float launch=position.z*${waveDuration};
  float t=elapsed-launch;
  float life=.11+.21*seed.z;
  if(t<0.||t>life){
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  vec3 axis=vec3(position.x,0.,position.y);
  float lift=.65+seed.z*(1.51+wet);
  vec3 v=axis*(.68+2.3*seed.w)+vec3(0.,lift-4.9*t,0.);
  vec3 p=finalWorld[3].xyz+axis*(${waveRadius}*position.z)+v*t;
  vec3 view=cameraPosition-p;
  vec3 across=normalize(cross(view,v)+vec3(.00001));
  float width=(.002+.012*seed.w)*smoothstep(.1,.48,position.z);
  uv=seed.xy*2.-1.;
  p+=across*(uv.x*width)+v*(.017+.022*seed.z)*uv.y;
  paint=vec4(mix(instanceColor.rgb,vec3(1.),.83*seed.w),.81*(1.-t/life)*smoothstep(.19,1.8,length(view)));
  gl_Position=viewProjection*vec4(p,1.);
}`
const sprayFragment = `
precision highp float;
varying vec2 uv;
varying vec4 paint;
void main(){
  gl_FragColor=vec4(paint.rgb,paint.a*max(0.,1.-dot(uv,uv)));
}`

export class BellCrest {
  private readonly shell
  private readonly drops
  private readonly ripples: NonNullable<ReturnType<typeof fractureSite>>[]=[]
  private readonly cracks=new Array<number>(maxRipples*4).fill(-1)
  constructor(private scene:Scene,private game:GameSimulation) {
    const material=(name:string,vertexSource:string,fragmentSource:string,extra=false)=>{
      const m=new ShaderMaterial(name,scene,{vertexSource,fragmentSource},{
        attributes:extra?['position','seed']:['position'],
        uniforms:['world','viewProjection','cameraPosition','viewSize','wet','cracks'],
        needAlphaBlending:true,
      })
      m.alphaMode=Constants.ALPHA_ADD
      m.disableDepthWrite=true
      m.backFaceCulling=false
      return m
    }
    this.shell=new Batch(CreateSphere('resonance front',{diameter:2,segments:42,slice:.5},scene),
      material('ringing air',vertexSource,fragmentSource),3)
    this.drops=new Batch(ribbons(scene),material('splintered crest',sprayVertex,sprayFragment,true),3)
  }

  fracture(hit:GameEvent,born:number) {
    if(hit.plaza===undefined)return
    const p=this.game.chimes.centres[hit.plaza]
    if(!p)return
    const ring=fractureSite(p,hit,born)
    if(!ring)return
    if(this.ripples.length===maxRipples)this.ripples.shift()
    this.ripples.push(ring)
  }

  resetFilm() {
    this.ripples.length=0
  }

  step(ground:GroundCover, remains:ArrowRemains, sound?:SoundEngine) {
    const {chimes,tick,time,actors}=this.game
    for(let i=0;i<chimes.centres.length;i++){
      const p=chimes.centres[i]
      const age=(tick-chimes.last[i])*STEP-waveDelay
      if(age<0 || age>=waveDuration+STEP)continue
      if(age<STEP){
        if(distanceSq(p,actors[0])<31*31)ground.crest(p,time-age,waveRadius,waveDuration)
        sound?.resonance?.(p)
      }
      remains.wave(p,Math.max(0,age-STEP)*waveRadius/waveDuration,
        Math.min(waveRadius,age*waveRadius/waveDuration),time)
    }
  }

  render(time:number,light:Lighting) {
    const {chimes}=this.game
    const eye=this.scene.activeCamera!.position
    const engine=this.scene.getEngine()
    let nearest=32**2
    light.crest.set(0,0,0,0)
    while(this.ripples.length && time-this.ripples[0].born>=decay)this.ripples.shift()
    let ringing=0, offset=0
    for(const p of this.ripples) {
      if(time<p.born)continue
      ringing|=1<<(p.plaza??0)
      this.cracks[offset++]=p.x
      this.cracks[offset++]=p.y
      this.cracks[offset++]=p.z
      this.cracks[offset++]=time-p.born
    }
    if(offset<this.cracks.length)this.cracks[offset+3]=-1
    for(let i=0;i<chimes.centres.length;i++){
      const p=chimes.centres[i]
      const elapsed=time-chimes.last[i]*STEP-waveDelay
      if(elapsed<0 || elapsed>waveDuration+.34)continue
      const d2=distanceSq(eye,p)
      if(d2>40**2)continue
      const origin={...p,y:0}
      const u=elapsed/waveDuration
      if(d2<nearest){
        light.crest.set(p.x,p.z,u,i+1)
        nearest=d2
      }
      if(u>.0001 && (u<=1 || (ringing & (1<<i)))){
        const reach=Math.min(1,u)
        const r=waveRadius*reach
        this.shell.slot=u
        this.shell.add(origin,r,waveHeight*reach,r,colours[i])
        this.shell.mat.setArray4('cracks',this.cracks)
        this.shell.mat.setArray2('viewSize',[engine.getRenderWidth(),engine.getRenderHeight()])
      }
      this.drops.slot=elapsed
      this.drops.add(origin,1,1,1,colours[i])
      this.drops.mat.setFloat('wet',weatherAt(time).wet)
    }
    this.shell.flush()
    this.drops.flush()
  }
}
