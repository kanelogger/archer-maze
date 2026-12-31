import { meterFor } from './LightMeter'
import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import '@babylonjs/core/Shaders/ShadersInclude/instancesVertex'
import '@babylonjs/core/Shaders/ShadersInclude/instancesDeclaration'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE, VISION } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, rng } from '../core/math'
import { cell, center } from '../core/maze'
import type { Vec2, Vec3 } from '../core/types'
import { Batch } from './Batch'
import type { Lighting } from './Lighting'

import { afterglow } from './Lanterns'
export { lampMount } from './Lanterns'

// The wick sits inside the cylindrical glass. Find the ray's nearest point
// to its axis so the flame moves behind the cage when viewed from the side.
export function lampGlass(scene: Scene) {
  const existing = scene.getMaterialByName('lantern glass')
  if (existing instanceof ShaderMaterial) return existing
  const vertexSource = `
    precision highp float;
    attribute vec3 position;
    #include<instancesDeclaration>
    uniform mat4 viewProjection;
    uniform vec3 cameraPosition;
    varying vec3 offset, sight;
    varying float seed;
    void main() {
      #include<instancesVertex>
      vec3 p = (finalWorld * vec4(position, 1.)).xyz;
      offset = p - finalWorld[3].xyz;
      sight = cameraPosition - p;
      seed = dot(finalWorld[3].xz, vec2(1.31, 2.02));
      gl_Position = viewProjection * vec4(p, 1.);
    }
  `
  const fragmentSource = `
    precision highp float;
    uniform float seconds;
    uniform vec2 exposureGain;
    uniform vec3 haze;
    varying vec3 offset, sight;
    varying float seed;
    float glassNoise(vec2 p) {
      vec3 v=fract(p.xyx*vec3(.1031,.11369,.13787));
      v+=dot(v,v.yzx+19.19);
      return fract((v.x+v.y)*v.z);
    }
    void main() {
      vec3 view = normalize(sight);
      float d = dot(offset.xz, view.xz) / max(.025, dot(view.xz, view.xz));
      float flutter = sin(seconds * 8.3 + seed) + .45 * sin(seconds * 14.7 + seed);
      float h = (offset.y - view.y * d + .093) / (.192 + .016 * flutter);
      float x = dot(vec2(-view.z, view.x), offset.xz) / .0755;
      float near=1.-smoothstep(3.2,10.,length(sight));
      float skew=x+(.084*flutter+.042*sin(seconds*13.+seed-h*7.))*max(h,0.);
      float r=sqrt(max(0.,1.-(h-.28)*(h-.28)*4.3));
      float width=.031+.173*r*(1.-smoothstep(.27,.77,h));
      float flame=(1.-smoothstep(.54*width,width+.076,abs(skew)))*
        smoothstep(-.04,.09,h)*(1.-smoothstep(.69,.97,h));
      float envelope=exp2(-6.4*skew*skew-4.6*(h-.3)*(h-.3));
      float scatter=exp2(-1.4*x*x-1.5*(h-.37)*(h-.37));
      float clear=1.-smoothstep(.072,.16,abs(offset.y+.009));
      vec3 color=mix(vec3(.34,.096,.035),vec3(.69,.21,.043),clear);
      color+=scatter*vec3(.39,.206,.024)+envelope*vec3(.26,.32,.072)+flame*vec3(.39,.44,.62);
      // The wick and chimney residue live in different spaces. The flame
      // moves inside the glass while imperfections stay fixed to its surface.
      float wick=(1.-smoothstep(.032,.085,abs(x)))*(1.-smoothstep(-.045,.02,h));
      color*=1.-.8*wick*near;
      if(near>0.){
        float arc=atan(offset.x,offset.z);
        vec2 cell=vec2(arc*5.,offset.y*55.);
        float dust=glassNoise(floor(cell*5.+seed));
        float residue=(.06+.21*(1.-clear))*(.37+.63*glassNoise(floor(cell)));
        // Thin vertical streaks of cold light slide with the glass curvature.
        // Soot around the cap softens them as it does the flame behind it.
        float reflection=smoothstep(.9,.992,abs(x));
        float roll=x+.008*(dust-.5)+.014*sin(offset.y*32.+seed);
        float strip=exp2(-564.*(roll-.743)*(roll-.743))+.74*exp2(-300.*(roll+.86)*(roll+.86));
        vec3 cold=vec3(.24,.37,.55)*reflection+vec3(.13,.22,.34)*strip*clear;
        color=mix(color,color*(.86+.14*clear-residue-.096*dust)+cold,near);
      }
      color*=exposureGain.y;
      vec3 high=max(vec3(0.),color-.77);
      color=min(color,vec3(.77))+.22*(1.-exp(-high/.22));
      // The small luminous wick remains visible through a longer column
      // of mist than the surrounding stone. Ease into the same distant haze.
      float transmission = exp(-.00061 * dot(sight, sight));
      gl_FragColor = vec4(mix(haze, color, transmission), 1.);
    }
  `
  const mat = new ShaderMaterial(
    'lantern glass',
    scene,
    { vertexSource, fragmentSource },
    { attributes: ['position'], uniforms: ['world', 'viewProjection', 'cameraPosition', 'seconds', 'haze'] },
  )
  mat.setColor3('haze', scene.fogColor)
  mat.setVector2('exposureGain',meterFor(scene).gain)
  return mat
}

// Each thin instance bounds a volume. Solve in unit-sphere space, where a
// camera ray has a simple closest point and chord, even at grazing angles.
const vertexSource = `
precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
varying vec3 eye, ray, radii, tint;
void main(){
  #include<instancesVertex>
  radii = abs(vec3(finalWorld[0].x, finalWorld[1].y, finalWorld[2].z));
  eye = (cameraPosition - finalWorld[3].xyz) / radii;
  ray = position - eye;
  tint = vec3(1.);
  #ifdef INSTANCESCOLOR
    tint = instanceColor.rgb;
  #endif
  gl_Position = viewProjection * finalWorld * vec4(position,1.);
}
`

const fragmentSource = `
precision highp float;
varying vec3 eye, ray, radii, tint;
uniform vec3 cameraPosition;
uniform float seconds;

#ifdef MIST
float hash(vec3 p) {
  p = fract(p * vec3(.1031,.1030,.0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 a = floor(p), q = fract(p);
  q *= q * (3. - 2. * q);
  vec4 lo = vec4(hash(a), hash(a+vec3(1,0,0)), hash(a+vec3(0,1,0)), hash(a+vec3(1,1,0)));
  vec4 hi = vec4(hash(a+vec3(0,0,1)), hash(a+vec3(1,0,1)), hash(a+vec3(0,1,1)), hash(a+vec3(1,1,1)));
  vec4 edges = mix(lo, hi, q.z);
  vec2 sides = mix(edges.xy, edges.zw, q.y);
  return mix(sides.x, sides.y, q.x);
}
#endif

void main(){
  vec3 dir = normalize(ray);
  float middle = -dot(eye,dir);
  vec3 offset = eye + dir * middle;
  float r2 = min(dot(offset,offset), 1.);
  vec3 stepWorld = dir * radii;
  float distanceToEye = length(stepWorld) * middle;
  float nearFade = smoothstep(.85, 2.6, distanceToEye);

  #ifdef MIST
    float halfChord = sqrt(1. - r2);
    float entry = max(0., middle - halfChord);
    float exitAt = middle + halfChord;
    // The damp stone is the bottom of the air column.
    if (stepWorld.y < -.00001) exitAt = min(exitAt, -cameraPosition.y / stepWorld.y);
    float path = max(0., exitAt-entry) * length(stepWorld);
    vec3 wind = seconds * vec3(.097, .014, -.053);
    vec3 sampleA = cameraPosition + stepWorld * mix(entry, exitAt, .32);
    vec3 sampleB = cameraPosition + stepWorld * mix(entry, exitAt, .73);
    float density = noise3(sampleA * vec3(1.1,3.,1.1) - wind);
    density += .46 * noise3(sampleB * vec3(2.3, 6., 2.3) - 2.35 * wind);
    float depth = .089 * path * smoothstep(.32,1.16,density) * (1. - r2);
    float visible = nearFade * (1. - smoothstep(14.,20.,distanceToEye));
    gl_FragColor = vec4(tint, visible * (1. - exp(-depth)));
  #else
    float visible = nearFade * (1. - smoothstep(11.,19.,distanceToEye));
    float scatter;
    if (radii.x > .3) {
      // Broad amber scattering with a tighter core around the glass.
      visible = nearFade * (1. - smoothstep(13., 44., distanceToEye));
      float core = smoothstep(9., 27., distanceToEye);
      scatter = .15 * exp2(-5.8 * r2) + (.12 + .17 * core) * exp2(-34. * r2);
    } else if (radii.x > .05) {
      scatter = .33 * exp2(-6. * r2) + 1.4 * exp2(-86. * r2);
    } else {
      scatter = .85 * exp2(-5. * r2);
    }
    gl_FragColor = vec4(tint, min(1., visible * scatter));
  #endif
}
`

function volumes(scene: Scene, fog: boolean) {
  const name = fog ? 'ground mist' : 'fireflies'
  const mat = new ShaderMaterial(
    name,
    scene,
    { vertexSource, fragmentSource },
    {
      attributes: ['position'],
      uniforms: ['world', 'viewProjection', 'cameraPosition', 'seconds'],
      defines: fog ? ['MIST'] : [],
      needAlphaBlending: true,
    },
  )
  mat.disableDepthWrite = true
  if (!fog) mat.alphaMode = Constants.ALPHA_ADD
  const sphere = CreateSphere(name, { diameter: 2, segments: fog ? 6 : 3 }, scene)
  sphere.alphaIndex = fog ? 0 : 1
  return new Batch(sphere, mat, fog ? 64 : 256)
}

function amber(light: number, green: number, blue: number) {
  return (Math.floor(255 * light) << 16) | (Math.floor(green * light) << 8) | Math.floor(blue * light)
}

interface Lamp extends Vec3 {
  index: number
  nx: number
  nz: number
  phase: number
}
interface Pocket extends Vec3 {
  rx: number
  rz: number
  ry: number
  phase: number
  tint: number
}

export class Air {
  private readonly glass: ShaderMaterial
  private readonly haze: Batch<ShaderMaterial>
  private readonly motes: Batch<ShaderMaterial>
  private readonly lamps: Lamp[]
  private readonly pockets: Pocket[] = []
  private readonly flies: (Vec2 & { phase: number })[] = []

  constructor(
    private scene: Scene,
    private game: GameSimulation,
    private light: Lighting,
  ) {
    this.glass = lampGlass(scene)
    this.haze = volumes(scene, true)
    this.motes = volumes(scene, false)
    const random = rng(0x45112)
    this.lamps = light.lamps.map((p,index) => {
      const c = center(cell(p))
      const nx = Math.abs(c.x - p.x) > CELL / 3 ? Math.sign(c.x - p.x) : 0
      const nz = nx ? 0 : Math.sign(c.z - p.z)
      return { ...p, index, nx, nz, phase: random() * 30 }
    })
    const { maze } = game
    for (const i of maze.open) {
      const p = center(i)
      if (random() < 0.32) this.flies.push({ ...p, phase: random() * 48 })
      if (random() > 0.48 && !maze.plazas.includes(i)) continue
      // Long banks follow open corridors, never extending into side walls.
      const alongX = !maze.walls[i - 1] && !maze.walls[i + 1]
      const alongZ = !maze.walls[i - SIZE] && !maze.walls[i + SIZE]
      const warm = this.lamps.some((a) => distanceSq(a, p) < 8)
      this.pockets.push({
        ...p,
        y: 0.048,
        phase: random() * 30,
        rx: alongX ? 3.32 : 1.81,
        rz: alongZ && !alongX ? 3.32 : 1.78,
        ry: 0.21 + 0.21 * random(),
        tint: warm ? 0xbbb7a9 : 0x89b6d4,
      })
    }
  }

  render() {
    const t = this.game.time
    const eye = this.scene.activeCamera!.position
    this.glass.setFloat('seconds', t)
    this.haze.mat.setFloat('seconds', t)
    for (const p of this.pockets) {
      if (distanceSq(p, eye) > (VISION + 2) ** 2) continue
      this.haze.add(p, p.rx, p.ry * (1 + 0.18 * Math.sin(0.66 * t + p.phase)), p.rz, p.tint)
    }
    const outages=this.light.lanterns
    for (const a of this.lamps) {
      if(outages&&!outages.litAt(a.index))continue
      const dist = distanceSq(a, eye)
      if (dist > 46 ** 2 || !hasLineOfSight(this.game.maze, eye, a)) continue
      this.lantern(a, t, dist <= VISION ** 2)
    }
    if(outages)for(let i=outages.fallen.length-1;i>=0;i--){
      const loss=outages.fallen[i], age=t-loss.at
      if(age>=1.4)break
      if(age<0||distanceSq(loss.site,eye)>22**2)continue
      const heat=afterglow(age),p=loss.site
      this.motes.add({...p,y:p.y-.119},.18,.24,.18,amber(heat,123,38))
      for(let j=0;j<12;j++){
        const a=j*4.117+loss.id
        const lift=.52+Math.sin(a)*.72
        const h=p.y+age*(lift-4.9*age)
        if(h<.02)continue
        const n=loss.normal
        const v=.18+.72*Math.sin(19*a)**2, u=1.21*Math.sin(7*a)
        const q={x:p.x+age*(v*n.x+u*n.z),y:h,z:p.z+age*(v*n.z-u*n.x)}
        const size=.028+.033*Math.cos(a)**2
        this.motes.add(q,size,size*1.49,size,amber((.64+.35*Math.sin(16*age+a))*Math.sqrt(heat),102,28))
      }
    }
    for (const f of this.flies) {
      if (distanceSq(f, eye) > VISION ** 2) continue
      const phase = f.phase + t * 0.83
      const pulse = 0.5 + 0.5 * Math.sin(phase * 2.4)
      if (pulse < 0.08) continue
      const p = {
        x: f.x + 1.42 * Math.sin(0.68 * phase) + 0.24 * Math.cos(1.94 * phase),
        y: 0.64 + 0.31 * Math.sin(phase * 1.73) + 0.14 * Math.cos(phase * 3.26),
        z: f.z + 1.34 * Math.cos(0.8 * phase),
      }
      const r = 0.103 + 0.03 * pulse
      this.motes.add(p, r, r, r, amber(pulse, 217, 82))
    }
    this.haze.flush()
    this.motes.flush()
  }

  private lantern(a: Lamp, t: number, nearby: boolean) {
    const { nx, nz, phase } = a
    const at = (depth: number, side: number, rise: number) => ({
      x: a.x + nx * depth + nz * side,
      y: a.y + rise,
      z: a.z + nz * depth - nx * side,
    })
    const pulse = 0.87 + 0.08 * Math.sin(t * 11 + a.z) + 0.044 * Math.cos(t * 17 + a.x)
    this.motes.add(at(-0.205, 0, 0), 0.67, 0.75, 0.67, amber(pulse, 137, 50))
    if (!nearby) return
    for (let i = 0; i < 12; i++) {
      const h = phase + i * 4.117
      const u = t * (0.25 + 0.012 * i) + h
      const p = at(0.25 + 0.46 * Math.sin(u), 0.66 * Math.cos(u * 1.82), 0.74 * Math.sin(u * 1.97) - 0.32)
      const r = 0.008 + 0.008 * (0.5 + 0.5 * Math.sin(h))
      this.motes.add(p, r, r, r, amber(0.39 + 0.22 * Math.sin(3 * u), 192, 88))
    }
    const age = (t * 0.61 + phase) % 1
    if (age < 0.52) {
      const p = at(-0.15 + 0.18 * age, 0.08 * Math.sin(t * 4 + phase), 0.27 + age * 0.9)
      this.motes.add(p, 0.012, 0.025, 0.012, amber(clamp(1 - 2 * age, 0, 1), 132, 24))
    }
  }
}
