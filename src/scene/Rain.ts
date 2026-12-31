import { meterFor } from './LightMeter'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import type { Scene } from '@babylonjs/core/scene'
import type { GameEvent, Maze, Vec2, Vec3 } from '../core/types'
import { ASSASSIN_ARC, CELL, SIZE, WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight, wallFraction } from '../core/collision'
import { wetnessAt } from '../core/StoneSurface'
import { cutTime } from '../core/slashTiming'
import { clamp, distanceSq, rng } from '../core/math'
import { weatherAt, windAt } from '../core/Weather'
import type { Lighting } from './Lighting'
import { lunarShadow, spectrum } from './Eclipse'

const count = 8960
const contacts = 12
const spray = 22

// Integral of the common gust field from this frame to each future
// landing and back to the drop's crossing of the parapet. With a fixed
// impact seed the horizontal velocity now follows the actual wind even
// when a gust changes direction halfway through the fall.
const bins=14
export function windTravel(time:number, curve:number[]=new Array(bins*2)) {
  const now=windAt(time)
  curve[8]=curve[9]=0
  for(const sign of [-1,1]){
    let last=now
    const dt=.25*sign
    for(let k=4+sign;k>=0&&k<bins;k+=sign){
      const t=time+(k-4)*.25
      const mid=windAt(t-dt*.5), end=windAt(t)
      curve[k*2]=curve[2*(k-sign)]+dt*(last.x+4*mid.x+end.x)/6
      curve[k*2+1]=curve[2*(k-sign)+1]+dt*(last.z+4*mid.z+end.z)/6
      last=end
    }
  }
  return curve
}
// Fixed world-space shower lattice, recycled outside the visible radius.
// The last 264 droplets use impact coordinates and independent trajectories.
// All four vertices share one seed, so a drop cannot tear as it wraps.
function rainField(scene: Scene) {
  const random = rng(0xa9c12b)
  const n = count + contacts * spray
  const positions = new Float32Array(n * 12)
  const uv = new Float32Array(n * 8)
  const factors = new Float32Array(n * 12)
  const indices = new Uint16Array(n * 6)
  for (let i = 0; i < n; i++) {
    const u = random(), v = random(), phase = random()
    const speed = random(), brightness = random()
    const slot = i < count ? -1 : Math.floor((i - count) / spray)
    for (let k = 0; k < 4; k++) {
      const a = 4 * i + k
      positions.set([u, v, phase], a * 3)
      factors.set([speed, brightness, slot], a * 3)
      uv.set([k & 1, k >> 1], a * 2)
    }
    const p = 4 * i
    indices.set([p, p + 1, p + 2, p + 1, p + 3, p + 2], i * 6)
  }
  const mesh = new Mesh('wind-driven rain', scene)
  const data = new VertexData()
  data.positions = positions
  data.uvs = uv
  data.indices = indices
  data.applyToMesh(mesh)
  mesh.setVerticesData('factors', factors, false, 3)
  mesh.isPickable = false
  mesh.alwaysSelectAsActiveMesh = true
  mesh.doNotSyncBoundingInfo = true
  mesh.alphaIndex = 2
  return mesh
}

const vertexSource = `
precision highp float;
attribute vec3 position, factors;
attribute vec2 uv;
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform vec4 climate;
uniform vec2 exposureGain;
uniform vec2 drift;
uniform vec2 travel[${bins}];
uniform highp sampler2D shelter;
${spectrum}
vec2 advection(float remaining){
  float u=clamp(remaining*4.+4.,.0,${bins-1}.-.00001);
  int i=int(u);
  return mix(travel[i],travel[i+1],fract(u));
}
uniform vec3 lanterns[4];
uniform vec4 landings[${contacts}];
uniform vec2 kicks[${contacts}];
varying vec4 tint;
varying vec2 edge;
void main(){
  float time=climate.x;
  vec3 p, velocity;
  float opacity, radius, exposure;
  if(factors.z<0.) {
    float width=mix(4.7,8.8,factors.x);
    float period=10./width;
    float phase=time/period+position.z;
    float rise=1.-fract(phase);
    float cycle=floor(phase);
    // New impact point on every fall. Do not bind positions to view yaw.
    vec2 uvw=fract(position.xy+cycle*vec2(.3731,.6711));
    vec2 land=mod(uvw*29.-cameraPosition.xz+14.5,29.)-14.5+cameraPosition.xz;
    float response=.56+.44*factors.x;
    vec2 wind=drift*response;
    vec2 xz=land-advection(rise*period)*response;
    p=vec3(xz.x,rise*10.,xz.y);
    velocity=vec3(wind.x,-width,wind.y);
    opacity=smoothstep(0.,.105,climate.y-.84*factors.y)*(.21+.31*factors.x);
    opacity*=1.-smoothstep(8.2,9.9,p.y);
    // Sample the wall mask where the drop passed the parapet. Show
    // the impact on top and withhold the rest of the path in its lee.
    float surface=.0;
    if(p.y<${WALL_HEIGHT} && opacity>.001) {
      vec2 upper=xz+response*advection((p.y-${WALL_HEIGHT})/width);
      float openness=textureLod(shelter,upper/${CELL*SIZE},0.).r;
      if(openness<.112){
        surface=${WALL_HEIGHT};
        if(p.y<surface-.18)opacity=0.;
        else p.xz=upper;
      }
    }
    float impact=p.y-surface;
    if(impact<.18 && opacity>.001){
      float a=surface>0.?1.+impact/.18:impact/.18;
      velocity=vec3(cos(position.x*31.),-1.5*cos(a*3.14159),sin(position.x*31.));
      p.y=surface+.004+.027*sin(a*3.14159);
      p.xz+=(1.-a)*.048*velocity.xz;
      opacity*=2.1*sin(a*3.14159);
    }
    radius=.0014+.0027*factors.x;
    exposure=.015+.008*factors.x;
  } else {
    int k=int(factors.z);
    vec4 mark=landings[k];
    float t=time-mark.z-.043*position.z;
    float arc=position.x*6.283185;
    float lift=(.58+1.62*position.y)*mark.w;
    vec2 vel=vec2(cos(arc),sin(arc))*(.43+1.67*factors.y)*mark.w+kicks[k];
    p=vec3(mark.x,.012,mark.y);
    p.xz+=vec2(cos(arc),sin(arc))*.074+vel*t;
    p.y+=t*(lift-4.9*t);
    velocity=vec3(vel.x,lift-9.8*t,vel.y);
    opacity=(.36+.42*factors.x)*smoothstep(0.,.018,t)*smoothstep(.0,.022,p.y)*smoothstep(.0,.45,mark.w);
    radius=(.0027+.0057*factors.x)*mark.w;
    exposure=.012;
  }
  vec3 fromEye=p-cameraPosition;
  float d=length(fromEye);
  opacity*=smoothstep(.76,1.9,d)*(1.-smoothstep(9.,13.2,d));
  if(opacity<.001 || p.y<0.){
    gl_Position=vec4(-2.,-2.,-2.,1.);
    return;
  }
  float projected=max(.0001,d*climate.w);
  vec3 side=normalize(cross(fromEye,velocity)+vec3(.000001));
  vec3 cool=vec3(.55,.72,.87)*skySpectrum()*exposureGain.y+vec3(.35,.39,.46)*climate.z;
  float glimmer=0.;
  for(int j=0;j<4;j++){
    vec3 toLamp=p-lanterns[j];
    glimmer+=exp2(-.65*dot(toLamp,toLamp));
  }
  tint=vec4(mix(cool,vec3(1.,.76,.35),smoothstep(.0,.8,glimmer)),
            opacity*min(1.,radius/projected)*(1.+2.6*glimmer));
  edge=2.*uv-1.;
  p+=side*edge.x*max(projected,radius)+velocity*(.5*exposure*edge.y);
  gl_Position=viewProjection*vec4(p,1.);
}`
const fragmentSource = `
precision highp float;
varying vec2 edge;
varying vec4 tint;
void main(){
  float coverage=(1.-edge.x*edge.x)*(1.-edge.y*edge.y);
  gl_FragColor=vec4(tint.rgb,min(.78,coverage*tint.a));
}`

/** A single, depth-tested alpha draw. No screen overlay or draw per drop. */
export class Rain {
  private readonly mesh: Mesh
  private readonly mat: ShaderMaterial
  private readonly landings = new Array<number>(contacts * 4).fill(0)
  private readonly kicks = new Array<number>(contacts * 2).fill(0)
  private readonly lamps = new Array<number>(12).fill(0)
  private readonly distances = new Float32Array(4)
  private readonly travel=new Array<number>(bins*2).fill(0)
  private cursor = 0
  private latest = -1

  constructor(private scene: Scene, private light: Lighting) {
    this.mesh = rainField(scene)
    this.mat = new ShaderMaterial('precipitation', scene, { vertexSource, fragmentSource }, {
      attributes: ['position', 'uv', 'factors'],
      uniforms: ['world', 'viewProjection', 'cameraPosition', 'climate', 'drift', 'travel', 'landings', 'kicks', 'lanterns'],
      samplers:['shelter'],
      needAlphaBlending: true,
    })
    this.mat.setTexture('shelter',light.shelterMap)
    this.mat.setVector4('lunarShadow',lunarShadow(scene))
    this.mat.setVector2('exposureGain',meterFor(scene).gain)
    this.mat.backFaceCulling = false
    this.mat.disableDepthWrite = true
    this.mesh.material = this.mat
  }

  resetFilm() {
    this.landings.fill(0)
    this.cursor = 0
    this.latest = -1
  }

  cut(slash: GameEvent, reach: number, time: number, maze: Maze, viewer: Vec2) {
    const eye = this.scene.activeCamera?.position
    if (!eye || !hasLineOfSight(maze, viewer, slash) || !hasLineOfSight(maze, eye, slash)) return
    const side = slash.side ?? 1
    const wet = weatherAt(time).wet
    for (let i = 0; i < 4; i++) {
      const u = .14 + i * .24
      const angle = (slash.yaw ?? 0) + side * (.5 - u) * ASSASSIN_ARC
      const dx = Math.sin(angle), dz = Math.cos(angle)
      const r = reach * (.61 + .24 * u)
      const d = Math.min(r, wallFraction(maze, slash, dx * (r + .24), dz * (r + .24)) * (r + .24) - .24)
      if (d < .52) continue
      const p = { x: slash.x + dx * d, z: slash.z + dz * d, y: 0 }
      const depth = wetnessAt(p.x, p.z, wet)
      if (depth < .38 || !hasLineOfSight(maze, viewer, p) || !hasLineOfSight(maze, eye, p)) continue
      const at = time + cutTime(u) + .021
      const impulse = (.18 + .48 * u) * depth
      this.light.waterStrike(p, at, impulse)
      this.splash(p, at, impulse, 2 * dx - 5 * side * dz, 2 * dz + 5 * side * dx)
    }
  }

  splash(p: Vec3, time: number, energy: number, vx: number, vz: number) {
    const eye = this.scene.activeCamera!.position
    if (distanceSq(p, eye) > 13 ** 2 || energy <= 0.04) return
    const k = this.cursor
    this.landings[k * 4] = p.x
    this.landings[k * 4 + 1] = p.z
    this.landings[k * 4 + 2] = time
    this.landings[k * 4 + 3] = clamp(energy, .18, 1.28)
    this.kicks[2 * k] = clamp(.11 * vx, -1.45, 1.45)
    this.kicks[2 * k + 1] = clamp(.11 * vz, -1.45, 1.45)
    this.cursor = (k + 1) % contacts
    this.latest = time
  }

  render(time: number) {
    const { rain, flash } = weatherAt(time)
    this.mesh.setEnabled(rain > .001 || time - this.latest < .68)
    if (!this.mesh.isEnabled()) return
    const camera = this.scene.activeCamera!
    const eye = camera.position
    const wind = windAt(time)
    const size = 1.45 * Math.tan(camera.fov / 2) / this.scene.getEngine().getRenderHeight()
    this.distances.fill(1e5)
    this.lamps.fill(-100)
    for (const lamp of this.light.lamps) {
      const d = distanceSq(lamp, eye)
      if (d > 16 ** 2 || d >= this.distances[3]) continue
      let j = 3
      while (j && d < this.distances[j - 1]) {
        this.distances[j] = this.distances[j-1]
        this.lamps.copyWithin(j * 3, (j - 1) * 3, j * 3)
        j--
      }
      this.distances[j] = d
      this.lamps[3 * j] = lamp.x
      this.lamps[3 * j + 1] = lamp.y
      this.lamps[3 * j + 2] = lamp.z
    }
    this.mat.setArray4('climate', [time, rain, flash, size])
    this.mat.setArray2('drift', [wind.x, wind.z])
    this.mat.setArray2('travel',windTravel(time,this.travel))
    this.mat.setArray4('landings', this.landings)
    this.mat.setArray2('kicks', this.kicks)
    this.mat.setArray3('lanterns', this.lamps)
  }
}
