import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder'
import type { Scene } from '@babylonjs/core/scene'
import type { Vec3 } from '../core/types'
import { Batch } from './Batch'

// The pad around each projected trajectory is measured in metres. Keep
// the total light bounded when a particle is smaller than one pixel.
// A glancing chip can be nearly stationary on screen.
const vertexSource = `
precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform float pixel;
varying vec4 colour;
varying vec3 path;
void main(){
  #include<instancesVertex>
  vec3 mid=finalWorld[3].xyz;
  vec3 flight=finalWorld[1].xyz;
  float size=length(finalWorld[0].xyz);
  vec3 toward=cameraPosition-mid;
  float d=max(.001,length(toward));
  toward/=d;
  vec3 side=cross(toward,flight);
  float span=length(side);
  if(span<.00001)side=cross(toward,vec3(.01,1.,.01));
  side=normalize(side);
  vec3 along=normalize(cross(side,toward));
  float radius=max(size,d*pixel);
  float pad=3.42*radius;
  vec3 p=mid+side*(position.x*2.*pad)+position.y*(flight+along*(2.*pad));
  float weight=smoothstep(.42,1.72,d)*min(1.,size/radius);
  colour=vec4(instanceColor.rgb,weight*instanceColor.a);
  path=vec3(position.x*6.84,(position.y+.5)*((span+2.*pad)/radius)-3.42,span/radius);
  gl_Position=viewProjection*vec4(p,1.);
}`

const fragmentSource = `
precision highp float;
varying vec4 colour;
varying vec3 path;
void main(){
  float u=clamp(path.y/max(.001,path.z),0.,1.);
  float edge=path.y-clamp(path.y,0.,path.z);
  float dist=path.x*path.x+edge*edge;
  float core=exp2(-dist*(2.37+2.1*u));
  float scattered=exp2(-dist*.429);
  float head=exp2(-path.y*path.y*.526);
  float heat=(.79*core+.19*scattered)*(.96-.93*u)+.39*head*scattered;
  vec3 glow=mix(colour.rgb,vec3(1.),.62*head*core);
  gl_FragColor=vec4(glow,clamp(heat*colour.a,0.,1.));
}`

export class Cinders {
  private readonly lines
  private active=false

  constructor(private scene:Scene){
    const material=new ShaderMaterial('cooling sparks',scene,{vertexSource,fragmentSource},{
      attributes:['position'],uniforms:['world','viewProjection','cameraPosition','pixel'],needAlphaBlending:true,
    })
    material.backFaceCulling=false
    material.disableDepthWrite=true
    material.alphaMode=Constants.ALPHA_ADD
    this.lines=new Batch(CreatePlane('spark flight',{size:1},scene),material,128)
    this.lines.flush()
  }

  trail(head:Vec3,tail:Vec3,radius:number,color:number,light:number) {
    if(radius<.00025||light<.02)return
    this.lines.slot=light
    this.lines.link(head,tail,radius,color)
    this.active=true
  }

  flush() {
    if(this.active) {
      const cam=this.scene.activeCamera
      const footprint=1.84*Math.tan((cam?.fov??1.18)/2)/Math.max(1,this.scene.getEngine().getRenderHeight())
      this.lines.mat.setFloat('pixel',footprint)
      this.active=false
    }
    this.lines.flush()
  }
}
