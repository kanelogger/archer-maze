import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { CreateTorus } from '@babylonjs/core/Meshes/Builders/torusBuilder'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Constants } from '@babylonjs/core/Engines/constants'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import { Axis } from '@babylonjs/core/Maths/math.axis'
import type { Scene } from '@babylonjs/core/scene'
import type { GameSimulation } from '../core/GameSimulation'
import type { Actor, GameEvent } from '../core/types'
import { hasLineOfSight } from '../core/collision'
import { Batch } from './Batch'

const vertexSource = `
precision highp float;
attribute vec3 position,normal;
#include<instancesDeclaration>
uniform mat4 viewProjection;
varying vec3 p,N,local,tint;
#ifndef WIND
  attribute vec4 wardHit;
  varying vec4 contact;
#endif
void main(){
  #include<instancesVertex>
  p=(finalWorld*vec4(position,1.)).xyz;
  local=position;
  mat3 b=mat3(finalWorld);
  N=normalize(b*(normal/vec3(dot(b[0],b[0]),dot(b[1],b[1]),dot(b[2],b[2]))));
  tint=vec3(1.);
  #ifdef INSTANCESCOLOR
    tint=instanceColor.rgb;
  #endif
  #ifndef WIND
    contact=wardHit;
  #endif
  gl_Position=viewProjection*vec4(p,1.);
}`
const fragmentSource = `
precision highp float;
uniform vec3 cameraPosition;
uniform float time;
#ifndef WIND
  varying vec4 contact;
#endif
uniform vec4 bubbles[8];
uniform vec2 viewSize;
varying vec3 p,N,local,tint;
void main(){
  vec3 eye=cameraPosition-p;
  float fade=smoothstep(.37,1.12,length(eye))*(1.-smoothstep(15.,26.,length(eye)));
  fade*=smoothstep(.012,.185,p.y);
  #ifdef WIND
    float u=fract(atan(local.z,local.x)/6.283185+.5);
    float alpha=pow(1.-u,2.)*smoothstep(0.,.057,u);
    gl_FragColor=vec4(tint,.33*alpha*fade);
  #else
    vec3 n=normalize(N);
    float f=pow(1.-abs(dot(n,normalize(eye))),3.);
    float pulse=0.;
    float age=time-contact.w;
    if(age>=0. && age<.51){
      float radius=length(contact.xyz-p);
      pulse=exp(-12.*abs(radius-age*3.4))*(1.-age*1.94);
    }
    float wave=.5+.5*sin(local.y*17.+1.65*sin(11.*local.x+time*2.)-time*5.);
    float shimmer=.56+.25*sin(24.*local.x+time*3.2)+.19*wave;
    float radius=length((gl_FragCoord.xy-.5*viewSize)/viewSize.y);
    // Additive shells wash out the person behind two shields. Test their
    // angular overlap along this pixel's ray and share the rim intensity.
    // Transform both the ray and each centre into the ellipsoid's metric.
    vec3 aspect=vec3(1.,1.46/2.15,1.);
    vec3 dir=normalize(-eye*aspect);
    float count=0.;
    for(int j=0;j<8;++j){
      float size=bubbles[j].w;
      if(size<=0.)continue;
      vec3 v=(bubbles[j].xyz-cameraPosition)*aspect;
      float depth=dot(v,dir);
      if(depth<0.)continue;
      vec3 offset=(v-depth*dir)/size;
      count+=1.-smoothstep(.68,.83,length(offset));
    }
    float exposure=1./(1.+max(0.,count-1.)*.88);
    float rim=(.018+f*(.18+.32*shimmer))*(.28+.72*smoothstep(.04,.22,radius));
    float alpha=exposure*(rim+.72*pulse);
    gl_FragColor=vec4(mix(tint,vec3(.8,1.,1.),.65*pulse+f*.22),fade*alpha);
  #endif
}`

export class Wards {
  private readonly shield: Batch<ShaderMaterial>
  private readonly wind: Batch<ShaderMaterial>
  private readonly hits = Array<number>(32).fill(-1)
  private readonly pendingBreak = new Uint8Array(8)
  // Uploaded in draw order, unlike hits which is indexed by stable actor id.
  private readonly contacts = new Float32Array(32).fill(-1)
  private readonly bubbles = Array<number>(32).fill(0)
  constructor(
    private scene: Scene,
    private game: GameSimulation,
  ) {
    const material = (wind: boolean) => {
      const mat = new ShaderMaterial(
        wind ? 'wind' : 'barrier',
        scene,
        { vertexSource, fragmentSource },
        {
          attributes: wind ? ['position', 'normal'] : ['position', 'normal', 'wardHit'],
          uniforms: ['world', 'viewProjection', 'cameraPosition', 'time', 'viewSize', 'bubbles'],
          needAlphaBlending: true,
          defines: wind ? ['WIND'] : [],
        },
      )
      mat.disableDepthWrite = true
      mat.alphaMode = Constants.ALPHA_ADD
      return mat
    }
    this.shield = new Batch(CreateSphere('shield', { segments: 24 }, scene), material(false), 8)
    this.shield.mesh.thinInstanceSetBuffer('wardHit', this.contacts, 4, false)
    this.wind = new Batch(
      CreateTorus('wind', { thickness: 0.033, tessellation: 44 }, scene),
      material(true),
      24,
    )
  }
  // The hit test has consumed the last plate. Keep its shell intact until
  // the interpolated blade reaches it, without starting the ripple early.
  resetFilm() {
    this.hits.fill(-1)
    this.pendingBreak.fill(0)
  }

  holdBreak(actor: number) {
    this.pendingBreak[actor] = 1
  }
  event(e: GameEvent) {
    if (e.armorBroken || e.type === 'kill' || e.type === 'respawn') this.pendingBreak[e.actor] = 0
    if (e.hit && e.armorLost) {
      const i = e.actor * 4
      // Translate the contact with its owner while the wave propagates.
      this.hits[i] = e.hit.x - e.x
      this.hits[i + 1] = e.hit.y - this.game.actors[e.actor].y
      this.hits[i + 2] = e.hit.z - e.z
      this.hits[i + 3] = this.game.time
    }
  }
  render(pose: Actor[]) {
    const t = this.game.time
    const engine = this.scene.getEngine()
    this.shield.mat.setArray2('viewSize', [engine.getRenderWidth(), engine.getRenderHeight()])
    this.shield.mat.setFloat('time', t)
    this.bubbles.fill(0)
    this.contacts.fill(-1)
    let slot = 0
    const camera = this.scene.activeCamera
    const forward = camera?.getDirection(Axis.Z)
    const eye = camera?.globalPosition
    const player = this.game.actors[0]
    for (const a of pose) {
      if (a.hp <= 0) continue
      const i = 4 * a.id
      const age = t - this.hits[i + 3]
      const shielded = a.armor || a.invulnerable || this.pendingBreak[a.id] || age < 0.19
      if (!shielded && !a.speedTime) continue
      const s = a.scale,
        p = { x: a.x, y: a.y + 0.96 * s, z: a.z }
      // Invisible shells must not dim a foreground shield or reveal an archer
      // behind cover. The shoulder camera and the actor can straddle a corner.
      if (a.id !== 0) {
        if (!hasLineOfSight(this.game.maze, player, a)) continue
        if (eye && forward) {
          const dx = p.x - eye.x,
            dy = p.y - eye.y,
            dz = p.z - eye.z
          if (dx * forward.x + dy * forward.y + dz * forward.z <= 0) continue
          if (dx * dx + dy * dy + dz * dz >= 26 * 26 || !hasLineOfSight(this.game.maze, eye, a)) continue
        }
      }
      if (shielded) {
        const spawn = a.invulnerable > 0
        const color = spawn ? (Math.sin(t * 15) > 0 ? 0xffe9ac : 0x6f644b) : 0x21ffb6
        this.shield.add(p, 1.46 * s, 2.15 * s, 1.46 * s, color)
        if (age >= 0 && age < 0.51) {
          this.contacts[slot] = p.x + this.hits[i]
          this.contacts[slot + 1] = a.y + this.hits[i + 1]
          this.contacts[slot + 2] = p.z + this.hits[i + 2]
          this.contacts[slot + 3] = this.hits[i + 3]
        }
        slot += 4
        this.bubbles[i] = p.x
        this.bubbles[i + 1] = p.y
        this.bubbles[i + 2] = p.z
        this.bubbles[i + 3] = s
      }
      if (a.speedTime || a.invulnerable) {
        for (let i = 0; i < 3; i++) {
          const flash = a.invulnerable ? 0.6 + 0.38 * Math.sin(17 * t) : 1
          this.wind.add(
            { x: a.x, z: a.z, y: a.y + (0.14 + 0.092 * i) * s },
            1.09 * s,
            s * flash,
            1.09 * s,
            a.invulnerable ? 0xffde6d : 0x8fdbff,
            Quaternion.RotationYawPitchRoll(t * 7.8 + 2.0944 * i, 0.098, 0.09),
          )
        }
      }
    }
    this.shield.mat.setArray4('bubbles', this.bubbles)
    this.shield.flush()
    if (slot) this.shield.mesh.thinInstanceBufferUpdated('wardHit')
    this.wind.flush()
  }
}
