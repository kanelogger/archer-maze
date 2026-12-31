import type { Scene } from '@babylonjs/core/scene'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { STEP } from '../config/balance'
import type { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { distanceSq } from '../core/math'
import { chimeFlight } from '../core/Courtyard'
import { waveRadius, waveDuration } from '../core/BellWave'
import type { GameEvent } from '../core/types'
import { media } from '../media'
import { Batch } from './Batch'
import street from './glsl/street.glsl?raw'

const vertexSource=`
precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
varying vec2 local;
varying vec3 worldPos;
varying float site;
void main(){
  #include<instancesVertex>
  local=position.xz*12.;
  worldPos=(finalWorld*vec4(position,1.)).xyz;
  site=instanceColor.a;
  gl_Position=viewProjection*vec4(worldPos,1.);
}
`

// Incised astronomical dial. Measure line widths in world space; integrate
// coverage across a pixel before fading distant, subpixel subdivisions.
// Moss and eroded paving interrupt the inlay and retain the stone underneath.
const fragmentSource=`
precision highp float;
uniform vec3 cameraPosition;
uniform vec4 peal[3];
uniform sampler2D granite;
${street}
varying vec2 local;
varying vec3 worldPos;
varying float site;
float sq(float x){return x*x;}
float line(float d,float w,float pix) {
  return min(1.,w/pix)*(1.-smoothstep(w-pix,w+pix,abs(d)));
}
float incision(vec2 p,vec2 a,vec2 b,float w,float pix){
  vec2 ab=b-a;
  return line(length(p-a-ab*clamp(dot(p-a,ab)/dot(ab,ab),0.,1.)),w,pix);
}
void main(){
  int id=clamp(int(site),0,2);
  vec4 note=peal[id];
  float age=note.z;
  float d=length(cameraPosition-worldPos);
  float r=length(local);
  float pix=max(.003,min(.18,length(fwidth(local))*.56));
  if (r>5.93 || d>32. || (r>3.79 && (age<0. || age>2.6)))discard;
  float a=atan(local.y,local.x+.00001);
  float band=max(line(r-2.96,.031,pix),line(r-3.41,.017,pix));
  band=max(band,line(r-3.51,.038,pix));
  band=max(band,line(r-1.24,.014,pix));
  float span=.2617994;
  float cut=mod(a+.5*span,span)-.5*span;
  vec2 polar=vec2(sin(cut),cos(cut))*r;
  float marks=incision(polar,vec2(0.,3.04),vec2(0.,3.31),.028,pix);
  marks=max(marks,line(length(polar-vec2(0.,3.22))-.112,.019,pix));
  float stepper=mod(a+.392699,.785398)-.392699;
  vec2 ray=vec2(abs(sin(stepper)),cos(stepper))*r;
  float radial=incision(ray,vec2(0.,2.797),vec2(.12,2.51),.018,pix);
  radial=max(radial,incision(ray,vec2(.12,2.51),vec2(.0,1.34),.015,pix));
  radial=max(radial,line(length(ray-vec2(.0,2.51))-.058,.021,pix));
  vec2 motif=vec2(abs(local.x),local.y);
  float sigil=0.;
  if(id==0){
    sigil=line(r-.522,.058,pix);
    sigil=max(sigil,incision(ray,vec2(.157,.65),vec2(.0,1.055),.043,pix));
    sigil=max(sigil,line(r-.22,.03,pix));
  } else if(id==1){
    sigil=incision(motif,vec2(0.,-.87),vec2(.65,-.18),.074,pix);
    sigil=max(sigil,incision(motif,vec2(.65,-.18),vec2(.85,.617),.067,pix));
    sigil=max(sigil,incision(motif,vec2(.69,-.035),vec2(.38,.356),.045,pix));
    sigil=max(sigil,incision(motif,vec2(.79,.39),vec2(.598,.811),.046,pix));
  } else {
    float inside=length(local-vec2(.35,.14))-.8;
    sigil=line(max(r-.89,-inside),.047,pix);
    vec2 star=abs(local-vec2(.43,.11));
    sigil=max(sigil,1.-smoothstep(.21-pix,.21+pix,min(star.x+star.y*3.,star.x*3.+star.y)));
  }
  float figure=max(max(band,marks),max(radial,sigil));
  float wave=0.;
  float carry=0.;
  if(age>=0. && age<2.6){
    // First the sound travels from the chosen wall to the centre. When the
    // shards land, a second slower crest crosses the engraved register.
    float t=age/${chimeFlight};
    float front=length(local-note.xy)-length(note.xy)*t;
    float outwards=r-(age-${chimeFlight})*${waveRadius/waveDuration};
    float arrival=exp2(-2.2*sq(front));
    float wake=exp2(-3.5*sq(outwards))*smoothstep(.63,1.12,age);
    wave=(.52*arrival+.62*wake)*(1.-smoothstep(4.45,5.93,r));
    carry=min(1.,arrival+wake+(.48+.52*cos(3.3*age-3.6*r))*exp(-age*.85)*t);
  }
  if(figure+wave<.015)discard;
  // Engraving survives on raised stones. Gaps in the design follow the
  // same joints that hold standing water instead of a second texture.
  vec2 uv=streetChart(worldPos.xz);
  vec4 tooling=texture2D(granite,uv);
  float patina=tooling.a*1.25-.25;
  float edge=smoothstep(.21,.53,patina);
  float worn=edge*(.46+.54*smoothstep(.23,.46,1.-tooling.b));
  vec3 lacquer=mix(vec3(.106,.138,.142),vec3(.67,.523,.279),worn);
  lacquer*=.81+.45*smoothstep(.31,.63,tooling.g);
  vec3 color=vec3(1.,.56,.14);
  if(id==1) color=vec3(.33,.96,.75);
  if(id==2) color=vec3(.78,.57,1.);
  float flare=clamp(wave*edge+carry*figure,0.,1.);
  float alpha=(.61*figure+.13*wave)*(.13+.87*edge);
  alpha=clamp(alpha+.51*flare,0.,1.)*(1.-smoothstep(16.,32.,d));
  gl_FragColor=vec4(mix(lacquer,color+.14,clamp(2.*flare,0.,1.)),alpha);
}`

export class Meridian {
  private readonly floors
  private readonly sites
  private readonly peals = Array<number>(12).fill(-1)

  constructor(private scene:Scene,private game:GameSimulation) {
    const shader=new ShaderMaterial('incised zodiac',scene,{vertexSource,fragmentSource},{
      attributes:['position'],uniforms:['world','viewProjection','cameraPosition','peal'],
      samplers:['granite'],needAlphaBlending:true,
    })
    shader.setTexture('granite',new Texture(media('/art/setts-relief.webp'),scene,false,true,Texture.TRILINEAR_SAMPLINGMODE))
    shader.disableDepthWrite=true
    this.floors=new Batch(CreateGround('inlaid stone',{},scene),shader,3)
    this.floors.mesh.alphaIndex=-1
    this.sites=game.maze.plazas.map(tile=>({...center(tile),y:.0035}))
  }

  capture(){return this.peals.slice()}
  resetFilm(tones?:number[]){
    this.peals.fill(-1)
    tones?.forEach((tone,i)=>this.peals[i]=tone)
  }

  event(e:GameEvent){
    if(e.type!=='chime'||e.plaza===undefined)return
    const i=4*e.plaza
    this.peals[i]=e.x-this.sites[e.plaza].x
    this.peals[i+1]=e.z-this.sites[e.plaza].z
    this.peals[i+3]=1
  }

  render(t:number){
    const eye=this.scene.activeCamera!.position
    for(let i=0;i<this.sites.length;i++){
      const p=this.sites[i]
      if(distanceSq(eye,p)>39**2)continue
      if(this.peals[i*4+3]>0)this.peals[i*4+2]=t-this.game.chimes.last[i]*STEP
      this.floors.slot=i
      this.floors.add(p,12,1,12,0xffffff)
    }
    this.floors.mat.setArray4('peal',this.peals)
    this.floors.flush()
  }
}
