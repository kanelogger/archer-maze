import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder'
import type { Scene } from '@babylonjs/core/scene'
import { clamp, distanceSq } from '../core/math'
import { weatherAt } from '../core/Weather'
import type { Vec3 } from '../core/types'
import type { StrikeMaterial } from './Arrowcraft'
import { Batch } from './Batch'

const vertexSource=`
precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
varying vec2 q;
varying vec4 mark;
void main(){
  #include<instancesVertex>
  q=2.*position.xy;
  mark=instanceColor;
  gl_Position=viewProjection*finalWorld*vec4(position,1.);
}`

// An irregular spall and the darker hollow that remains after rain has
// washed the chalk away. Oak opens along its fibres. A glancing strike
// leaves a longer, silver score on iron, not a deep circular puncture.
const fragmentSource=`
precision highp float;
varying vec2 q;
varying vec4 mark;
uniform float flash;
float rand(vec2 p){
  vec3 w=fract(p.xyx*vec3(.1031,.103,.0973));
  w+=dot(w,w.yzx+33.33);
  return fract((w.x+w.y)*w.z);
}
void main(){
  float seed=mark.g*41.;
  float kind=floor(mark.w);
  float fade=fract(mark.w);
  float px=clamp(fwidth(q.x)+fwidth(q.y),.004,.29);
  float angle=atan(q.y,q.x+.00001);
  float grit=rand(floor(q*33.)+seed);
  if(kind==3.) {
    // Dust pressed into a damp heel, a worn waist and the separate ball
    // of the boot. A shear in the launch direction scuffs the outer welt.
    vec2 s=vec2(q.x+.21*(mark.b*2.-1.)*q.y,q.y);
    float toe=length((s-vec2(.013,.32))*vec2(2.61,1.93));
    float heel=length((s+vec2(0.,.52))*vec2(3.02,3.11));
    float welt=abs(s.x-.059*sin(3.54*s.y))+.62*abs(s.y+.194);
    float sole=1.-smoothstep(.69,.98+px,min(min(toe,heel),welt*3.7)+grit*.13);
    float grooves=sin(s.y*47.+9.*abs(s.x)+seed);
    float mud=sole*(.75+.24*grooves)*(.4+.6*grit);
    gl_FragColor=vec4(vec3(.069,.073,.071)*(.82+.75*mark.r+.4*flash),mud*fade);
    return;
  }
  float flake=.036*sin(angle*5.+seed)+.042*sin(angle*8.-seed)+.021*sin(angle*13.+seed*2.);
  float r=length(q)+flake;
  float cone=1.-smoothstep(.15,.42+px,r+grit*.095);
  float hole=1.-smoothstep(.08,.20+px,r+grit*.05);
  vec3 earth=mix(vec3(.11,.125,.151),vec3(.73,.74,.68),.77+.22*grit);
  float cut=0.,exposed=0.;
  float side=mark.b*2.-1.;
  if(kind==1.){
    float grain=abs(q.x+.036*sin(11.*q.y+seed)+.098*side*q.y);
    float split=grain+.069*abs(q.y)+.017*grit;
    float lengthwise=1.-smoothstep(.52,.93,abs(q.y));
    cut=(1.-smoothstep(.042,.076+px*.42,split))*lengthwise;
    float curled=abs(grain-.128+.043*abs(q.y)+.02*sin(seed+q.y*17.));
    exposed=(1.-smoothstep(.018,.036+px*.42,curled))*lengthwise*(.46+.54*grit);
    earth=vec3(.91,.648,.34)*(.76+.39*grit);
  }else if(kind==2.){
    vec2 p=vec2(q.x*.6+side*q.y,q.y*.6-side*q.x);
    float scratch=abs(p.y+.024*sin(p.x*7.+seed))+.06*abs(p.x);
    exposed=(1.-smoothstep(.021,.056+px*.36,scratch))*(1.-smoothstep(.22,.51,abs(p.x)));
    earth=vec3(.89,.84,.73);
    cone*=.43;
    hole*=.4;
  }else{
    float vein=abs(sin(2.5*angle+.19*sin(22.*r+seed)+seed));
    cut=(1.-smoothstep(.008,.018+.32*px,vein*r))*(1.-smoothstep(.26,.74+grit*.14,r));
    exposed=(1.-smoothstep(.24,.72,r))*smoothstep(.8,1.,grit)*.87;
  }
  float chipped=max(exposed,cone*(.55+.43*grit));
  float black=max(hole,cut);
  float alpha=max(black,chipped*(.6+.4*fade))*(1.-smoothstep(.79,1.,length(q)));
  if(alpha<.01)discard;
  vec3 c=mix(earth,vec3(.014,.011,.016),black);
  gl_FragColor=vec4(c*(.46+.47*mark.r+.36*flash)*mix(vec3(.80,.91,1.),vec3(1.,.9,.76),mark.r),alpha*.94);
}`

export type Scar={
  site:Vec3
  normal:Vec3
  time:number
  surface:StrikeMaterial
  energy:number
  shear:number
  boot?:number
}

export class ImpactTraces{
  private readonly marks:Batch<ShaderMaterial>
  constructor(private scene:Scene,private lamps:readonly Vec3[]){
    const program=new ShaderMaterial('fracture face',scene,{vertexSource,fragmentSource},{
      attributes:['position'],uniforms:['world','viewProjection','flash'],needAlphaBlending:true,
    })
    program.backFaceCulling=false
    program.disableDepthWrite=true
    const plane=CreatePlane('impact scars',{},scene)
    plane.alphaIndex=-1
    this.marks=new Batch(plane,program,48)
  }
  render(scars:Scar[],t:number){
    const eye=this.scene.activeCamera!.position
    const weather=weatherAt(t)
    this.marks.mat.setFloat('flash',weather.flash)
    for (const {site,normal,time,surface,energy,shear,boot} of scars){
      if(time>t||distanceSq(site,eye)>13*13)continue
      const offset=(eye.x-site.x)*normal.x+(eye.z-site.z)*normal.z
      if(offset<.07)continue
      const kind=boot?3:surface==='oak'||surface==='shield'?1:surface==='iron'?2:0
      const yaw=Math.atan2(normal.x,normal.z)
      // Use the moisture at contact. A cleared shower must not bring
      // back a scuff that was washed away several seconds earlier.
      const fade=boot ? .96*Math.exp((time-t)*(.041+.174*weatherAt(time).rain))
        : .22+.77*Math.exp((time-t)*(.017+.137*weather.wet))
      if(fade<.012)continue
      const diameter=boot?.36*boot:(.11+.14*energy)*(kind===2?.59:1)
      const seed=Math.floor((time*102.9+site.y*248.3)%255)
      let light=0
      for(const lamp of this.lamps){
        const d2=distanceSq(site,lamp)+(lamp.y-site.y)**2
        if(d2>14)continue
        const incident=(lamp.x-site.x)*normal.x+(lamp.z-site.z)*normal.z
        if(incident>=0)light=Math.max(light,(1-d2/14)**2)
      }
      const color=(Math.floor(light*255)<<16)|(seed<<8)|Math.round(127*(1+clamp(shear,-1,1)))
      this.marks.slot=kind+fade
      this.marks.add(site,kind===1?.61*diameter:diameter,diameter,.01,color,Quaternion.RotationYawPitchRoll(yaw,0,0))
    }
    this.marks.flush()
  }
}
