import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Frustum } from '@babylonjs/core/Maths/math.frustum'
import { Matrix, Quaternion, Vector3 as V, Vector4 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, MATCH_TIME, SIZE } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq, rng } from '../core/math'
import { cell, center } from '../core/maze'
import { wetnessAt } from '../core/StoneSurface'
import type { Actor, Maze, Vec3 } from '../core/types'
import { weatherAt } from '../core/Weather'
import { Batch } from './Batch'
import { lunarShadow, spectrum } from './Eclipse'
import type { Boot } from './Footwork'
import { lampMount, type FallenLamp } from './Lanterns'
import { moonDirection } from './Sky'

const gravity = 9.8
const lifetime = 58
const turn = Math.PI * 2
type Point = [number, number, number]

// A fractured piece of chimney glass and the curled lip of a broken
// brass rim. Each has a real underside and finite thickness.
const glass: Point[] = [
  [-0.5, -0.5, -0.34],
  [0.21, -0.5, -0.47],
  [0.487, -0.5, -0.19],
  [-0.34, -0.5, 0.49],
  [-0.455, 0.42, -0.351],
  [0.19, 0.49, -0.418],
  [0.413, 0.32, -0.157],
  [-0.32, 0.49, 0.44],
]
const brass: Point[] = []
for (const x of [-0.5, 0, 0.5]) {
  const y = x === 0 ? -0.5 : x < 0 ? 0.19 : 0.096
  for (const h of [y, y + 0.298]) for (const z of [-0.5, 0.5]) brass.push([x, h, z])
}

// The sheet also receives the contact shadow under a chip. All four
// materials and all the visible lamps share one instanced draw.
function debrisMesh(scene: Scene) {
  const p: number[] = [],
    indices: number[] = [],
    uv: number[] = [],
    parts: number[] = [],
    normals: number[] = []
  function quad(points: Point[], a: number, b: number, c: number, d: number) {
    const first = p.length / 3
    for (const i of [a, b, c, d]) {
      const [x, y, z] = points[i]
      p.push(x, y, z)
      uv.push(2 * x, -2 * z)
      parts.push(points === glass ? 0 : points === brass ? 1 : 2)
    }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }
  // Blend contact first and the actual solid on top.
  quad(
    [
      [-0.5, 0, -0.5],
      [0.5, 0, -0.5],
      [0.5, 0, 0.5],
      [-0.5, 0, 0.5],
    ],
    0,
    1,
    2,
    3,
  )
  quad(glass, 0, 3, 2, 1)
  quad(glass, 4, 5, 6, 7)
  for (let j = 0; j < 4; j++) {
    const i = (j + 1) % 4
    quad(glass, j, i, i + 4, j + 4)
  }
  for (const j of [0, 4]) {
    quad(brass, j, j + 1, j + 5, j + 4)
    quad(brass, j + 2, j + 6, j + 7, j + 3)
    quad(brass, j, j + 4, j + 6, j + 2)
    quad(brass, j + 1, j + 3, j + 7, j + 5)
  }
  quad(brass, 0, 2, 3, 1)
  quad(brass, 8, 9, 11, 10)
  VertexData.ComputeNormals(p, indices, normals)
  const mesh = new Mesh('broken lanterns', scene)
  const data = new VertexData()
  Object.assign(data, { positions: p, indices, normals, uvs: uv })
  data.applyToMesh(mesh)
  mesh.setVerticesData('part', parts, false, 1)
  mesh.alphaIndex = -1
  mesh.isPickable = false
  return mesh
}

// Integrate the known showers once. A film seek sees the same accumulated
// runoff. The end of a storm cannot bring an older stain back.
const rainfall = new Float64Array(MATCH_TIME + 1)
for (let i = 1; i < rainfall.length; i++) rainfall[i] = rainfall[i - 1] + weatherAt(i - 0.5).rain
function rainTo(t: number) {
  const stamp = clamp(t, 0, MATCH_TIME)
  const i = Math.min(MATCH_TIME - 1, Math.floor(stamp))
  return rainfall[i] + (stamp - i) * (rainfall[i + 1] - rainfall[i])
}

const vertexSource = `
precision highp float;
attribute vec3 position,normal;
attribute vec2 uv;
attribute float part;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec4 climate;
uniform vec3 cameraPosition,moon;
varying vec3 face,site;
varying vec2 q,halfway;
varying vec4 state;
void main(){
  #include<instancesVertex>
  float kind=floor(instanceColor.a);
  float age=climate.w-fract(instanceColor.a)*512.;
  bool contact=part>1.5 && kind<1.5;
  if((contact && finalWorld[3].y>.16)||(!contact && abs(part-min(2.,kind))>.1)||
      (kind<1.5 && age>34.)||(kind>2.5 && age>42.)){
    gl_Position=vec4(2.,2.,2.,1.);
    return;
  }
  q=uv;
  state=vec4(kind,age,instanceColor.r,instanceColor.g);
  site=(finalWorld*vec4(position,1.)).xyz;
  if(contact){
    state.x=4.;
    state.w=1.-smoothstep(.0,.16,finalWorld[3].y);
    site.xz+=.56*(site.xz-finalWorld[3].xz);
    site.y=.0016;
  }
  mat3 basis=mat3(finalWorld);
  vec3 size2=vec3(dot(basis[0],basis[0]),dot(basis[1],basis[1]),dot(basis[2],basis[2]));
  face=normalize(basis*(normal/max(size2,vec3(1.e-7))));
  vec3 halfRay=normalize(normalize(cameraPosition-site)+moon+vec3(.0001));
  halfway=vec2(dot(halfRay,basis[0]),-dot(halfRay,basis[2]))*inversesqrt(size2.xz);
  gl_Position=viewProjection*vec4(site,1.);
}`

const fragmentSource = `
precision highp float;
uniform vec3 cameraPosition,moon;
uniform vec4 climate;
${spectrum}
varying vec3 face,site;
varying vec2 q,halfway;
varying vec4 state;
float hash(vec2 p){
  vec3 v=fract(p.xyx*vec3(.1031,.103,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
}
float grain(vec2 p){
  vec2 a=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(a),hash(a+vec2(1.,0.)),f.x),
             mix(hash(a+vec2(0.,1.)),hash(a+1.),f.x),f.y);
}
float bevel(vec2 p, vec2 a, vec2 b, float pixel) {
  vec2 edge=normalize(b-a);
  float distanceToEdge=abs(dot(p-a,vec2(-edge.y,edge.x)));
  float tilt=dot(edge,halfway);
  return (1.-smoothstep(.019,.073+.24*pixel,distanceToEdge))*(.18+.82*exp2(-19.*tilt*tilt));
}
void main(){
  float kind=state.x, age=max(0.,state.y), seed=state.z;
  vec3 view=cameraPosition-site;
  float range=length(view);
  vec3 V=view/max(.001,range);
  float near=1.-smoothstep(8.5,12.,range);
  float fade=1.-smoothstep(21.,34.,age);
  if(kind>3.5){
    float shadowMask=1.-smoothstep(.21,.96,length(q));
    gl_FragColor=vec4(.011,.013,.018,.53*state.w*near*shadowMask*fade);
    return;
  }
  vec3 fill=sqrt(skySpectrum());
  if(kind>1.5){
    float rain=max(0.,climate.y-state.w*128.);
    float n=grain(4.69*q+seed*91.);
    float grit=grain(21.3*q+seed*37.);
    float alpha;
    vec3 color;
    if(kind<2.5){
      // Soot fans above the shade. A narrow tongue of lamp oil darkens
      // the stone below the cup. The wooden mount occludes the middle.
      float x=q.x+.16*q.y*(seed-.5)+.069*(n-.5);
      float y=q.y+.23;
      float plume=length(vec2(x*(1.39-.49*y),y-.36));
      float burn=1.-smoothstep(.23,.86,plume-.33*(n-.5)-.11*(grit-.5));
      float run=1.-smoothstep(.03,.105,abs(abs(x)-.19-.061*n));
      run*=smoothstep(-.82,-.43,y)*(1.-smoothstep(-.18,.22,y));
      alpha=(.91*burn+.45*run)*(.68+.32*grit)*exp(-.029*rain);
      alpha*=smoothstep(0.,.12,age)*(1.-smoothstep(37.,57.,age));
      color=mix(vec3(.009,.011,.012),vec3(.075,.056,.042),n*.67);
    }else{
      // An irregular thin film spreading over the setts. Trace colours
      // occur mainly on the thinnest lip at grazing incidence.
      float r=length(q)/(.16+.84*smoothstep(0.,.97,age));
      float edge=r+.32*(n-.5)+.143*(grit-.5);
      float pool=1.-smoothstep(.61,.815,edge);
      float halo=1.-smoothstep(.008,.137,abs(edge-.665));
      float reach=pow(1.-max(.0,V.y),2.);
      vec3 oil=.46+.31*cos(vec3(.0,2.1,4.2)+edge*16.+7.*n+V.y*3.);
      alpha=(.65*pool+.29*halo)*exp(-.113*rain)*(1.-smoothstep(18.,42.,age));
      color=vec3(.031,.034,.039)+(.107+.54*reach)*oil*(.13+.74*halo);
    }
    float frame=1.-smoothstep(.83,1.,max(abs(q.x),abs(q.y)));
    gl_FragColor=vec4(color*fill,clamp(alpha*frame*near,0.,.93));
    return;
  }
  vec3 N=normalize(face);
  if(dot(N,V)<=0.)discard;
  float fresnel=pow(1.-clamp(dot(N,V),0.,1.),4.);
  vec3 R=reflect(-V,N);
  float light=pow(max(.0,dot(moon,R)),55.);
  float sky=smoothstep(-.4,.75,R.y);
  float facet=1.-smoothstep(.14,.68,abs(N.y));
  vec3 env=vec3(.26,.41,.56)*(.12+.88*sky)*fill;
  vec3 sun=vec3(.43,.58,.71)*light*sqrt(moonSpectrum());
  vec3 color;
  float alpha;
  if(kind<.5){
    // A thin, polished fracture returns a band of sky even when the
    // flat pane is nearly transparent. Limit it to the actual cut.
    vec2 a=vec2(-.91,.702), b=vec2(.38,.836);
    vec2 c=vec2(.826,.314), d=vec2(-.64,-.88);
    float pixel=clamp(fwidth(q.x)+fwidth(q.y),.035,1.85);
    float lip=max(max(bevel(q,a,b,pixel),bevel(q,b,c,pixel)),max(bevel(q,c,d,pixel),bevel(q,d,a,pixel)));
    lip*=min(1.,.73/pixel);
    float shift=.61+.39*cos(seed*41.+12.*V.x-7.*V.z);
    float edge=clamp(.47*facet+.42*fresnel+lip*(.69+.41*shift),0.,1.);
    vec3 glass=mix(vec3(.048,.123,.144),vec3(.133,.118,.087),smoothstep(.62,.91,seed));
    color=glass+env*(.43+.31*shift+edge)+sun;
    color+=vec3(.24,.33,.41)*fill*lip*shift;
    alpha=.266+.56*edge+.16*seed;
  }else{
    float roll=smoothstep(.56,.94,abs(q.y));
    color=vec3(.312,.205,.112)*(.46+.63*seed+.24*roll)+env*(.27+.44*roll)+sun*.56;
    alpha=.937;
  }
  color+=climate.z*vec3(.33,.42,.49);
  gl_FragColor=vec4(color,near*fade*alpha);
}`

function scatter(loss: FallenLamp, maze: Maze) {
  const { normal, site, id, at, speed } = loss
  const random = rng(Math.imul(id + 1, 0xa235b) ^ Math.floor(19 * site.x + 193 * site.z))
  const strength = clamp(speed / 48, 0.24, 1)
  const index = cell(site)
  const c = center(index)
  const u = (site.x - c.x) * normal.z - (site.z - c.z) * normal.x
  const side = normal.z - normal.x * SIZE
  const yaw = Math.atan2(normal.x, normal.z)
  const wet = wetnessAt(site.x + normal.x * 0.61, site.z + normal.z * 0.61, weatherAt(at).wet)
  const delay = (height: number, vy: number) => (vy + Math.sqrt(vy * vy + 2 * gravity * height)) / gravity
  const oil = delay(site.y - 0.18, -0.46)
  const shift = (random() - 0.5) * 0.27
  const residue = Math.floor(random() * 255) * 65536 + Math.round((rainTo(at) * 255) / 128) * 256
  const chips = []
  let still = 0
  for (let i = 0; i < 17; i++) {
    const metal = i < 3
    const angle = turn * (i * 0.381966 + random() * 0.09)
    const radius = lampMount.glassRadius * 0.72
    const start = random() * 0.087
    const height = site.y + (metal ? -0.167 : (random() - 0.5) * lampMount.glassHeight)
    const vy = (random() * 2.51 - 1.46) * strength
    const impact = delay(height, vy)
    const up = (gravity * impact - vy) * (0.135 + 0.147 * random()) * (1 - 0.32 * wet)
    const bounce = (2 * up) / gravity
    const slide = 0.179 + 0.157 * random()
    const along = Math.sin(angle) * radius
    const speedX = (random() - 0.5) * 3.63 * strength
    const stop = maze.walls[index + Math.sign(speedX) * side]
      ? CELL / 2 - 0.233 - (u + along) * Math.sign(speedX)
      : Infinity
    const width = metal ? 0.071 + 0.054 * random() : i % 4 === 3 ? 0.096 + 0.046 * random() : 0.041 + 0.058 * random()
    chips.push({
      metal,
      start,
      height,
      vy,
      impact,
      up,
      bounce,
      slide,
      along,
      speedX,
      stop,
      width,
      depth: metal ? 0.013 + 0.012 * random() : width * (0.39 + 0.48 * random()),
      thickness: metal ? 0.013 + 0.016 * random() : 0.003 + 0.004 * random(),
      tint: Math.floor(255 * random()) * 65536,
      forward: Math.max(0.76 * width - lampMount.glassDepth, Math.cos(angle) * radius),
      speedZ: 0.49 + 1.36 * strength * random(),
      turn: angle,
      spin: (random() - 0.5) * 23,
      friction: (0.32 + 0.21 * random()) * (1 - 0.39 * wet),
    })
    still = Math.max(still, start + impact + bounce + slide)
  }
  return { loss, chips, still, yaw, residue, oil, shift }
}

type Spill = ReturnType<typeof scatter>
type Chip = Spill['chips'][number]
type Contact = Pick<Boot, 'ankle' | 'yaw' | 'landed'>
type Crush = { at: number; bits: number; last: number }

function travelAt(c: Chip, t: number) {
  const skid = clamp(t - c.impact - c.bounce, 0, c.slide)
  const bounce = clamp(t - c.impact, 0, c.bounce)
  return Math.min(t, c.impact) + c.friction * (bounce + 0.57 * skid * (1 - (0.5 * skid) / c.slide))
}

function wallOffset(c: Chip, travel: number) {
  const x = c.speedX * travel
  return c.along + (Math.abs(x) > c.stop ? Math.sign(x) * (c.stop - 0.23 * (Math.abs(x) - c.stop)) : x)
}

// Intersect the four lower edges of the actual resting prism with the
// same toe and heel ellipses as the wet footprint. Work in sole space.
const sole = [
  [0.061, 0.068, 0.102],
  [-0.086, 0.054, 0.068],
]
function underfoot(spill: Spill, chip: Chip, t: number, boot: Contact, scale: number) {
  const { site, normal: n } = spill.loss
  const travel = travelAt(chip, t)
  const along = wallOffset(chip, travel),
    away = chip.forward + chip.speedZ * travel
  const x = site.x + along * n.z + away * n.x - boot.ankle.x
  const z = site.z - along * n.x + away * n.z - boot.ankle.z
  if (x * x + z * z > (0.171 * scale + 0.11) ** 2) return false
  const sn = Math.sin(boot.yaw),
    cs = Math.cos(boot.yaw)
  const u = x * cs - z * sn,
    v = x * sn + z * cs
  const turn = spill.yaw + chip.turn + chip.spin * travel - boot.yaw
  const sx = chip.width * Math.sin(turn),
    cx = chip.width * Math.cos(turn)
  const sz = chip.depth * Math.sin(turn),
    cz = chip.depth * Math.cos(turn)
  for (const [offset, width, length] of sole) {
    let lastX = 0,
      lastZ = 0
    for (let j = 0; j <= 4; j++) {
      const corner = glass[j % 4]
      const a = (u + cx * corner[0] + sz * corner[2]) / (width * scale)
      const b = (v - sx * corner[0] + cz * corner[2] - offset * scale) / (length * scale)
      if (a * a + b * b <= 1) return true
      if (j) {
        const dx = a - lastX,
          dz = b - lastZ
        const f = clamp(-(lastX * dx + lastZ * dz) / (dx * dx + dz * dz), 0, 1)
        if ((lastX + f * dx) ** 2 + (lastZ + f * dz) ** 2 <= 1) return true
      }
      lastX = a
      lastZ = b
    }
  }
  return false
}

/** No live simulation state. Only nearby casualties own a cached scatter.
 * Once the last fragment stops, the GPU keeps its transforms until a seek,
 * a change of visibility, or the removal of an old spill. */
export class LampDebris {
  private readonly batch: Batch<ShaderMaterial>
  private readonly climate = new Vector4()
  private readonly planes = Frustum.GetPlanes(Matrix.Identity())
  private readonly rotation = new Quaternion()
  private readonly point = new V()
  private active: Spill[] = []
  private next: Spill[] = []
  private moving = false
  private readonly layouts = new WeakMap<FallenLamp, Spill>()
  private readonly crushed = new Map<number, Crush>()
  private saved?: Float64Array

  constructor(
    private scene: Scene,
    private game: GameSimulation,
  ) {
    const material = new ShaderMaterial(
      'lamp remnants',
      scene,
      { vertexSource, fragmentSource },
      {
        attributes: ['position', 'normal', 'uv', 'part'],
        uniforms: ['world', 'viewProjection', 'cameraPosition', 'moon', 'climate', 'lunarShadow'],
        needAlphaBlending: true,
      },
    )
    material.backFaceCulling = false
    material.disableDepthWrite = true
    material.setVector4('climate', this.climate)
    material.setVector4('lunarShadow', lunarShadow(scene))
    material.setVector3('moon', moonDirection(game.entrance.yaw))
    this.batch = new Batch(debrisMesh(scene), material, 128)
    this.batch.flush()
  }

  private layout(event: FallenLamp) {
    let entry = this.layouts.get(event)
    if (!entry) this.layouts.set(event, (entry = scatter(event, this.game.maze)))
    return entry
  }

  // Capture only changed masks. Later sounds never modify an older still.
  capture() {
    if (!this.crushed.size || this.saved) return this.saved
    const state = new Float64Array(this.crushed.size * 4)
    let i = 0
    for (const [id, hit] of this.crushed) {
      state[i++] = id
      state[i++] = hit.at
      state[i++] = hit.bits
      state[i++] = hit.last
    }
    return (this.saved = state)
  }

  resetFilm(saved?: Float64Array) {
    this.crushed.clear()
    this.saved = saved
    if (!saved) return
    for (let i = 0; i < saved.length; i += 4) {
      this.crushed.set(saved[i], { at: saved[i + 1], bits: saved[i + 2], last: saved[i + 3] })
    }
  }

  /** Count newly crushed, audible pieces on one plant. Consume contacts
   * independently of visibility and playback, then gate the sound. */
  press(breaks: readonly FallenLamp[], actor: Actor, boot: Contact, time: number) {
    if (!breaks.length || !boot.landed || !actor.hp || actor.y > 0) return 0
    let count = 0
    for (let i = breaks.length - 1; i >= 0; i--) {
      const loss = breaks[i],
        age = time - loss.at
      if (age > 34) break
      if (age < 0.4 || distanceSq(loss.site, boot.ankle) > 3.7 ** 2) continue
      const spill = this.layout(loss)
      let mark = this.crushed.get(loss.id)
      if (mark && mark.at !== loss.at) mark = undefined
      let fresh = 0
      for (let j = 0; j < spill.chips.length; j++) {
        const c = spill.chips[j]
        if (c.metal || (mark && mark.bits & (1 << j))) continue
        const t = age - c.start
        if (t < c.impact + c.bounce || !underfoot(spill, c, t, boot, actor.scale)) continue
        if (!mark) this.crushed.set(loss.id, (mark = { at: loss.at, bits: 0, last: -1 }))
        mark.bits |= 1 << j
        fresh++
      }
      if (!fresh || !mark) continue
      this.saved = undefined
      if (time - mark.last < 0.35) continue
      mark.last = time
      count += fresh
    }
    if (!count || !actor.id) return count
    const listener = this.game.actors[0]
    return distanceSq(listener, boot.ankle) <= 64 && hasLineOfSight(this.game.maze, listener, boot.ankle) ? count : 0
  }

  render(breaks: readonly FallenLamp[], time: number) {
    if (!this.active.length && !breaks.length) return
    const camera = this.scene.activeCamera
    let moving = false,
      changed = false,
      prepared = false
    for (let i = breaks.length - 1; i >= 0; i--) {
      const loss = breaks[i],
        age = time - loss.at
      if (age > lifetime) break
      if (age < 0 || !camera || distanceSq(loss.site, camera.position) > 15 * 15) continue
      if (!prepared) {
        Frustum.GetPlanesToRef(camera.getTransformationMatrix(), this.planes)
        prepared = true
      }
      // Test the whole scatter, including the bounce beyond the source.
      const p = this.point.set(loss.site.x, 1.52, loss.site.z)
      if (this.planes.some((plane) => plane.dotCoordinate(p) < -3.8)) continue
      const last = this.active[this.next.length]
      const item = last?.loss === loss ? last : this.layout(loss)
      changed ||= item !== last
      moving ||= age <= item.still
      this.next.push(item)
    }
    if (this.next.length) {
      const weather = weatherAt(time)
      this.climate.set(weather.wet, rainTo(time), weather.flash, time)
    }
    if (changed || moving || this.moving || this.next.length !== this.active.length) {
      for (const item of this.next) this.draw(item, time - item.loss.at)
      this.batch.flush()
      const old = this.active
      this.active = this.next
      this.next = old
    }
    this.next.length = 0
    this.moving = moving
  }

  private draw({ loss, chips, yaw, residue, oil, shift }: Spill, age: number) {
    const { normal: n, site: p, at } = loss
    const q = this.rotation
    const place = (x: number, y: number, z: number) =>
      this.point.set(p.x + x * n.z + z * n.x, y, p.z - x * n.x + z * n.z)
    this.batch.slot = 2 + at / 512
    this.batch.add(
      place(0, p.y + 0.089, 0.003 - lampMount.glassDepth),
      0.93,
      1,
      1.47,
      residue,
      Quaternion.RotationYawPitchRollToRef(yaw, Math.PI * 0.5, 0, q),
    )
    if (age >= oil) {
      this.batch.slot = 3 + (at + oil) / 512
      this.batch.add(
        place(shift, 0.0012, 0.594),
        1.161,
        1,
        0.807,
        residue,
        Quaternion.RotationYawPitchRollToRef(yaw + shift, 0, 0, q),
      )
    }
    for (const c of chips) {
      const t = age - c.start
      if (t < 0) continue
      const first = Math.min(t, c.impact)
      const second = clamp(t - c.impact, 0, c.bounce)
      const travel = travelAt(c, t)
      const h =
        t < c.impact
          ? c.height + c.vy * first - gravity * first * first * 0.5
          : c.up * second - gravity * second * second * 0.5
      const settle = Math.max(0, 1 - second / c.bounce)
      Quaternion.RotationYawPitchRollToRef(
        yaw + c.turn + c.spin * travel,
        settle * Math.sin(c.spin * t),
        settle * (c.turn + 0.71 * c.spin * t),
        q,
      )
      // Exact support height of the tumbling prism. At rest the lowest
      // vertex sits 2 mm above the paving, just over its contact shadow.
      const ax = 2 * (q.x * q.y + q.z * q.w) * c.width
      const ay = (1 - 2 * (q.x * q.x + q.z * q.z)) * c.thickness
      const az = 2 * (q.y * q.z - q.x * q.w) * c.depth
      let support = 0
      for (const v of c.metal ? brass : glass) support = Math.max(support, -v[0] * ax - v[1] * ay - v[2] * az)
      this.batch.slot = (c.metal ? 1 : 0) + (at + c.start) / 512
      this.batch.add(
        place(wallOffset(c, travel), h + 0.002 + support, c.forward + c.speedZ * travel),
        c.width,
        c.thickness,
        c.depth,
        c.tint,
        q,
      )
    }
  }
}
