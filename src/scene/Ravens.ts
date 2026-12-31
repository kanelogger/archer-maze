import { meterFor } from './LightMeter'
import type { Scene } from '@babylonjs/core/scene'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { GameSimulation } from '../core/GameSimulation'
import { STEP, WALL_HEIGHT } from '../config/balance'
import { clamp, distanceSq, rng } from '../core/math'
import { weatherAt, windAt } from '../core/Weather'
import type { GameEvent, Vec3 } from '../core/types'
import { Batch } from './Batch'
import { lunarShadow, spectrum } from './Eclipse'

type Point = [number, number, number]
const tau = 2 * Math.PI

// A blunt, hooked bill, a tucked neck, a deep breast and tapered rump.
// The wing has a closed, cambered leading edge. Overlapping, curved
// primaries, secondaries and rectrices form the actual silhouette.
export function corvid(scene: Scene) {
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = []
  const plumes: number[] = [],
    uvs: number[] = []
  function add(p: Point, wing: number, free: number, tone: number, kind: number, across = 0) {
    const i = positions.length / 3
    positions.push(...p)
    plumes.push(wing, free, tone, kind)
    uvs.push(across, free)
    return i
  }
  function strip(a: number, b: number) {
    indices.push(a, b, a + 1, b, b + 1, a + 1)
  }
  const body = [
    [-0.182, 0.013, 0.015, 0.013],
    [-0.132, 0.006, 0.042, 0.034],
    [-0.073, -0.003, 0.062, 0.056],
    [0.023, -0.006, 0.081, 0.081],
    [0.071, 0.003, 0.077, 0.077],
    [0.117, 0.015, 0.059, 0.057],
    [0.142, 0.032, 0.046, 0.053],
    [0.168, 0.052, 0.049, 0.052],
    [0.201, 0.055, 0.046, 0.047],
    [0.226, 0.049, 0.034, 0.036],
    [0.243, 0.044, 0.032, 0.022],
    [0.267, 0.041, 0.022, 0.017],
    [0.291, 0.036, 0.014, 0.014],
    [0.303, 0.025, 0.002, 0.006],
  ]
  const sectors = 10
  for (const [row, [z, y, rx, ry]] of body.entries()) {
    const beak = row >= 10
    for (let j = 0; j <= sectors; j++) {
      const a = (tau * j) / sectors
      const top = Math.sin(a)
      const throat = row === 6 || row === 7
      const ragged = throat && top < 0 ? -0.004 * Math.cos(j * 11) : 0
      const light = (beak ? 0.51 : throat ? 0.69 : 0.53) + 0.16 * top
      const k = add([Math.cos(a) * rx, y + top * ry + ragged, z], 0, 0, light, beak ? 3 : 0, j / sectors)
      if (row && j) strip(k - sectors - 2, k - 1)
    }
  }

  // Rounded, asymmetric vanes widen away from the root and curl at
  // the tip. Each barb line lies in the local plane of its own feather.
  function feather(root: Point, tip: Point, side: number, width: number, tone: number, primary = false) {
    const x = tip[0] - root[0],
      z = tip[2] - root[2]
    const span = Math.hypot(x, z),
      ux = -z / span,
      uz = x / span
    const lateral = side || Math.sign(tip[0]) || 1
    let previous = 0
    for (const t of primary ? [0, 0.49, 0.796, 0.94] : [0, 0.58, 0.932]) {
      const bend = width * 1.01 * lateral * t * (1 - t)
      const taper = t === 0 ? 0.67 : t < 0.6 ? 1 : !primary ? 0.88 : t < 0.9 ? 0.76 : 0.424
      const y = root[1] + (tip[1] - root[1]) * t + 0.009 * t * (1 - t)
      for (const s of [-1, 1]) {
        const r = bend + width * taper * (s + 0.073 * lateral)
        const id = add(
          [root[0] + x * t + ux * r, y - 0.002 * s * lateral, root[2] + z * t + uz * r],
          side,
          t,
          tone,
          2,
          s,
        )
        if (s === -1) {
          if (t > 0) strip(previous, id)
          previous = id
        }
      }
    }
    const point = add(tip, side, 1, tone * 0.76, 2, 0)
    indices.push(previous, point, previous + 1)
  }
  for (let j = 0; j < 12; j++) {
    const t = (j - 5.5) / 5.5
    feather(
      [0.027 * t, 0.016, -0.094],
      [0.112 * t, 0.025 - 0.019 * t * t, -0.339 + 0.079 * Math.abs(t) ** 1.27],
      0,
      0.0148,
      0.48 + 0.19 * (1 - Math.abs(t)),
    )
  }

  for (const side of [-1, 1]) {
    // The scapulars and coverts have thickness. Each section curves
    // around a rounded nose and joins the secondary feather roots.
    const sections = [
      [0.028, 0.027, 0.091, -0.089, 0.04],
      [0.075, 0.032, 0.109, -0.111, 0.039],
      [0.135, 0.043, 0.094, -0.122, 0.032],
      [0.192, 0.049, 0.081, -0.117, 0.028],
      [0.249, 0.053, 0.104, -0.111, 0.022],
      [0.294, 0.058, 0.127, -0.092, 0.019],
      [0.351, 0.049, 0.124, -0.086, 0.016],
      [0.423, 0.042, 0.098, -0.044, 0.012],
      [0.472, 0.029, 0.075, -0.013, 0.006],
    ]
    const cross = [
      [0, 0],
      [0.18, 0.81],
      [0.51, 0.73],
      [1, -0.18],
      [0.51, -0.39],
      [0.16, -0.59],
      [0, 0],
    ]
    for (const [i, [x, y, lead, trail, thickness]] of sections.entries()) {
      for (const [j, [u, h]] of cross.entries()) {
        const id = add(
          [side * x, y + h * thickness, lead + (trail - lead) * u],
          side,
          u * 0.22,
          0.56 + 0.19 * h + 0.14 * (1 - u),
          1,
          u,
        )
        if (i && j) strip(id - cross.length - 1, id - 1)
      }
    }
    // The inner edge is one continuous fan, with just the distal tips
    // separating. The outer feathers are free to twist behind the wrist.
    for (let j = 0; j < 10; j++) {
      const t = j / 9
      const x = 0.056 + 0.242 * t
      feather(
        [side * x, 0.027 + 0.009 * t, -0.034],
        [side * (x + 0.007 + 0.056 * t), 0.004 + 0.003 * t, -0.185 + 0.015 * t - 0.012 * Math.sin(t * 3.14)],
        side,
        0.0224,
        0.47 + 0.09 * (j % 3),
      )
    }
    const tips = [
      [0.398, -0.169],
      [0.447, -0.147],
      [0.49, -0.117],
      [0.538, -0.087],
      [0.582, -0.047],
      [0.612, -0.002],
      [0.603, 0.052],
      [0.575, 0.092],
      [0.533, 0.119],
      [0.482, 0.126],
    ]
    for (const [j, [x, z]] of tips.entries()) {
      const t = j / 9
      const root: Point = [side * (0.277 + 0.087 * t), 0.039 + 0.004 * t, -0.066 + 0.159 * t]
      feather(
        root,
        [side * x, -0.012 + 0.028 * t - 0.014 * Math.sin(j * 0.77), z],
        side,
        0.0217 + 0.0053 * Math.sin(t * 3.14),
        0.53 + 0.054 * (j % 4),
        true,
      )
    }
    // Hackles at the throat and tiny glints on the eyes and hooked bill.
    for (let j = 0; j < 3; j++) {
      const x = 0.019 + 0.013 * j
      feather([side * x, 0.007, 0.152], [side * (x + 0.006), -0.032 + 0.006 * j, 0.101 - 0.008 * j], 0, 0.009, 0.62)
    }
    const eye = add([side * 0.046, 0.065, 0.207], 0, 0, 0.85, 4)
    for (const [y, z] of [
      [0.06, 0.203],
      [0.064, 0.199],
      [0.071, 0.203],
      [0.069, 0.211],
      [0.063, 0.214],
    ])
      add([side * 0.045, y, z], 0, 0, 0.52, 4)
    for (let i = 0; i < 5; i++) indices.push(eye, eye + i + 1, eye + 1 + ((i + 1) % 5))
  }
  VertexData.ComputeNormals(positions, indices, normals)
  const mesh = new Mesh('ravens', scene)
  const data = new VertexData()
  Object.assign(data, { positions, normals, uvs, indices })
  data.applyToMesh(mesh)
  mesh.setVerticesData('plumes', plumes, false, 4)
  return mesh
}

const vertexSource = `
precision highp float;
attribute vec3 position,normal;
attribute vec4 plumes;
attribute vec2 uv;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 cameraPosition, haze, moon;
uniform vec4 climate;
${spectrum}
varying vec3 shade;
varying vec3 vanes;
mat2 turn(float angle) {
  float c=cos(angle),s=sin(angle);
  return mat2(c,s,-s,c);
}
void main(){
  #include<instancesVertex>
  float phase=instanceColor.a,effort=instanceColor.r;
  float yaw=instanceColor.g*2.-1.;
  float noise=instanceColor.b-.5;
  float wing=plumes.x,span=abs(position.x),flex=plumes.y;
  vec3 p=position,N=normal;
  float flap=sin(phase),sweep=cos(phase);
  float recovery=effort*smoothstep(-.13,.91,sweep);
  if(wing!=0.){
    // Integrate the humerus, forearm and manus separately. In recovery
    // the elbow folds back, the wrist lifts and the outer vanes trail
    // behind. A slight left-right asymmetry trims the banking turn.
    float trim=wing*(.093*yaw+.032*noise);
    float upper=.084+effort*(.854*flap+.128*sin(2.*phase-.46))+trim;
    float fore=.074+effort*(.876*sin(phase-.27)+.083*sin(2.*phase))+.158*recovery+trim;
    float hand=.031+effort*.994*sin(phase-.694)-.476*recovery+trim;
    float tip=max(-1.37,hand-.308*sweep*effort-.126*recovery);
    vec4 lengthAlong=clamp(span-vec4(.038,.162,.295,.454),vec4(0.),vec4(.124,.133,.159,.235));
    vec4 theta=vec4(upper,fore,hand,tip);
    vec4 tuck=vec4(.36,-.177,.51,.54)*recovery;
    vec4 horizontal=cos(theta)*lengthAlong;
    float twist=effort*(.22*sweep+.096*flap)*(.39+.61*smoothstep(.053,.41,span));
    vec2 section=turn(twist)*vec2(p.z,p.y-.036);
    float angle=mix(upper,fore,smoothstep(.11,.221,span));
    angle=mix(angle,hand,smoothstep(.236,.355,span));
    angle=mix(angle,tip,smoothstep(.401,.536,span));
    p.x=wing*(min(.038,span)+dot(cos(tuck),horizontal)-section.y*sin(angle));
    p.y=.036+dot(sin(theta),lengthAlong)+section.y*cos(angle);
    p.z=section.x-dot(sin(tuck),horizontal)-.027*effort*sweep;
    // A loaded feather bends smoothly from its base. Keep the web intact
    // at the wrist; only the long unsupported tips fan apart.
    float vane=smoothstep(.251,.568,span)*flex*flex;
    p.y+=vane*(.023*effort*flap-.017*recovery);
    p.z+=vane*(.069*clamp(position.z*5.,-.58,.58)-.035*recovery);
    N.zy=turn(twist)*N.zy;
    N.xy=turn(wing*angle)*N.xy;
    N.xz=turn(-wing*.4*recovery)*N.xz;
  }else{
    // Keep the eye steady while the chest counters the downstroke.
    float head=smoothstep(.079,.213,p.z);
    p.y-=effort*.009*sin(phase-.51)*(1.-head);
    if(p.z<-.1){
      float tail=smoothstep(.102,.32,-p.z);
      float flare=tail*(.21*recovery+.26*abs(yaw));
      p.x+=p.x*flare-yaw*.048*tail;
      p.y+=tail*(.026*effort*sin(phase-.963)+.054*yaw*position.x);
      p.z+=.011*flare;
    }
  }
  vec3 worldPoint=(finalWorld*vec4(p,1.)).xyz;
  vec3 ray=worldPoint-cameraPosition;
  float r=length(ray);
  vec3 V=-ray/max(.001,r);
  vec3 n=normalize(mat3(finalWorld)*N);
  if(dot(n,V)<0.)n=-n;
  float rim=pow(1.-clamp(dot(n,V),0.,1.),3.);
  float light=max(0.,dot(n,moon))*climate.x;
  float silver=pow(max(0.,dot(moon,-V)),5.)*climate.x;
  float vault=.5+.5*n.y;
  float wet=(.58*climate.y+.42*climate.z)*vault;
  float shine=pow(max(0.,dot(reflect(-V,n),moon)),14.+15.*wet)*climate.x;
  // Midnight blue on black. Let the moon pick out the convex leading
  // edge and the translucent tip, leaving the breast in cool shadow.
  vec3 fill=sqrt(skySpectrum()), key=sqrt(moonSpectrum());
  vec3 base=vec3(.033,.051,.083)*(.56+plumes.z+.36*noise)*(1.-.16*wet)*fill;
  vec3 sheen=vec3(.119,.193,.283)*((.25*light+(.58+.34*wet)*shine)*key+.21*vault*fill+.56*climate.w);
  sheen+=vec3(.124,.188,.233)*rim*((.31+.16*flex)*fill+.77*silver*key);
  if(plumes.w>2.5)base+=vec3(.021,.028,.031)*plumes.z*fill;
  if(plumes.w>3.5)sheen+=vec3(.221,.257,.293)*smoothstep(.64,.84,plumes.z)*key;
  float mist=1.-exp(-.00039*r*r);
  shade=mix(base+sheen,haze*fill,mist);
  vanes=vec3(uv,float(plumes.w>1.5&&plumes.w<2.5));
  gl_Position=viewProjection*vec4(worldPoint,1.);
}`
const fragmentSource = `
precision highp float;
uniform vec2 exposureGain;
varying vec3 shade,vanes;
void main(){
  float line=abs(vanes.x);
  float pixel=fwidth(vanes.x);
  float shaft=1.-smoothstep(.03,.077+pixel*.43,line);
  float ribs=vanes.y*112.-line*11.;
  float pattern=sin(ribs)*(1.-smoothstep(.54,3.,fwidth(ribs)));
  float fine=1.-smoothstep(.12,.88,pixel);
  float textureLight=vanes.z*fine*(.2*shaft+.046*pattern-.13*line);
  gl_FragColor=vec4(shade*(1.+textureLight)*exposureGain.y,1.);
}`

interface Flight {
  start: Vec3
  born: number
  angle: number
  speed: number
  lift: number
  bend: number
  phase: number
  size: number
}

const limit = 54
const ease = (u: number) => u * u * (3 - 2 * u)
const rise = (a: number) => 0.44 * a + 0.67 * (1 - Math.exp(-a * 2.8))

/** Analytic turns allow deterministic seek, including the delayed launch
 * of each follower. The birds bank into a turn, then fan out downwind. */
export function flightAt(f: Flight, t: number) {
  const a = clamp(t - f.born, 0, 7.2)
  const spread = a / 0.78
  const rate = 1 - Math.exp(-spread)
  const travel = f.speed * (a - 0.64 * rate)
  const turn = 0.53 * Math.exp(-0.56 * a)
  const sweep = f.angle + f.bend * rate * (1 - turn)
  // Differentiate the horizontal path. Point the bill along the
  // tangent of the turn rather than along the radius from the tower.
  const turnRate = f.bend * (((1 - rate) * (1 - turn)) / 0.78 + 0.56 * turn * rate)
  const along = f.speed * (1 - (0.64 * (1 - rate)) / 0.78)
  const across = travel * turnRate
  const speed = Math.hypot(along, across)
  const heading = sweep + Math.atan2(across, along)
  const breeze = windAt(f.born)
  const drift = 0.42 * a * rate
  const climb = f.lift * rise(a)
  const phase =
    f.phase + tau * ((2.54 + 0.2 * Math.sin(f.phase)) * a + 1.31 * rate) + 0.23 * Math.sin(4 * a + f.phase)
  const glide = ease(clamp((a - 1.56 - 0.34 * Math.sin(f.phase)) * 1.24, 0, 1))
  const effort = 1 - glide * (0.952 - 0.36 * Math.max(0, Math.sin(2.57 * a + f.phase)) ** 4)
  const size = f.size * ease(clamp(a * 6, 0, 1)) * ease(clamp(7.2 - a, 0, 1))
  return {
    x: f.start.x + Math.sin(sweep) * travel + breeze.x * drift,
    y: f.start.y + climb - 0.034 * effort * Math.sin(phase) + rate * 0.34 * Math.cos(f.phase + 1.65 * a),
    z: f.start.z + Math.cos(sweep) * travel + breeze.z * drift,
    heading,
    phase,
    size,
    pitch: -0.69 * Math.atan2(f.lift * (0.44 + 1.876 * Math.exp(-2.8 * a)), speed) + 0.027 * effort * Math.cos(phase),
    bank: -Math.atan2(speed * turnRate, 9.8) * ease(clamp(a * 4, 0, 1)) + 0.078 * Math.cos(a * 1.65 + f.phase),
    effort,
  }
}

// Fit climb rates once when the roost breaks. Heights are affine in
// lift, so nearby alternatives can be checked against shared samples of
// the actual paths. No steering state or per-frame neighbour search.
function spaceFlight(flock: Flight[], start: number) {
  const bands = [0, 0.29, -0.29, 0.63, -0.63, 1.04, -1.04, 1.5, -1.5]
  const samples = 54
  const forecast = new Float32Array(flock.length * samples * 4)
  const clearance = new Float32Array(bands.length)
  for (let i = 0; i < flock.length; i++) {
    const bird = flock[i]
    const first = i * samples * 4
    clearance.fill(0.67 ** 2)
    for (let k = 0; k < samples; k++) {
      const t = start + 0.1 * (k + 1) + 0.1 * Math.max(0, k - 38)
      if (t < bird.born + 0.037) continue
      const p = flightAt(bird, t)
      const index = first + 4 * k
      const scale = rise(t - bird.born)
      forecast[index] = p.x
      forecast[index + 1] = p.y
      forecast[index + 2] = p.z
      forecast[index + 3] = scale
      for (let other = 4 * k; other < first; other += samples * 4) {
        if (!forecast[other + 3]) continue
        const d2 = (p.x - forecast[other]) ** 2 + (p.z - forecast[other + 2]) ** 2
        if (d2 >= 0.67 ** 2) continue
        const dy = p.y - forecast[other + 1]
        for (let b = 0; b < bands.length; b++)
          clearance[b] = Math.min(clearance[b], d2 + (dy + scale * bands[b]) ** 2)
      }
    }
    let best = 0
    for (let b = 1; b < bands.length; b++) {
      const climb = bird.lift + bands[b]
      if (climb > 2.23 && climb < 5.5 && clearance[b] > clearance[best]) best = b
    }
    if (!best) continue
    bird.lift += bands[best]
    for (let k = first; k < first + samples * 4; k += 4) forecast[k + 1] += bands[best] * forecast[k + 3]
  }
}

export class Ravens {
  private readonly flock
  private readonly paths: Flight[] = []
  private readonly turn = Quaternion.Identity()
  private readonly climate = [1, 0, 0, 0]
  private next = 0

  constructor(
    private scene: Scene,
    private game: GameSimulation,
    moon: Vec3,
  ) {
    const mat = new ShaderMaterial(
      'raven plumage',
      scene,
      { vertexSource, fragmentSource },
      {
        attributes: ['position', 'normal', 'uv', 'plumes'],
        uniforms: ['world', 'viewProjection', 'cameraPosition', 'moon', 'haze', 'climate'],
      },
    )
    mat.setVector3('moon', moon)
    mat.setVector4('lunarShadow', lunarShadow(scene))
    mat.setVector2('exposureGain',meterFor(scene).gain)
    mat.setColor3('haze', scene.fogColor)
    mat.setArray4('climate', this.climate)
    mat.backFaceCulling = false
    this.flock = new Batch(corvid(scene), mat, limit)
  }

  capture() {
    return { next: this.next, paths: this.paths.slice() }
  }
  resetFilm(snapshot?: ReturnType<Ravens['capture']>) {
    this.paths.length = 0
    this.next = snapshot?.next ?? 0
    if (snapshot) this.paths.push(...snapshot.paths)
  }

  event(e: GameEvent) {
    if (e.type !== 'chime' || e.plaza === undefined) return
    const plaza = e.plaza
    // The impact may be presented on a later display frame. Seed
    // from the recorded strike so a seek cannot swap the whole flock.
    const last = this.game.chimes.last[plaza]
    const tick = last >= 0 ? last : this.game.tick
    const time = tick * STEP
    if (time < this.next) return
    this.next = time + 0.9
    const random = rng(0xc4a51 ^ tick ^ plaza)
    const yaw = e.yaw ?? 0
    // A roost needs real masonry. Lift from the sills over the struck
    // standard first, then the two neighbouring sides. The far side
    // stays clear. Neither the shooter nor a hidden actor is queried.
    const roosts = this.game.chimes.plates
      .filter((g) => g.plaza === plaza && Math.cos(g.yaw - yaw) > -0.5)
      .sort((a, b) => Math.cos(b.yaw - yaw) - Math.cos(a.yaw - yaw))
    const court = this.game.chimes.centres[plaza]
    const flight: Flight[] = []
    for (const [index, source] of roosts.entries()) {
      const sn = Math.sin(source.yaw),
        cs = Math.cos(source.yaw)
      const turn = Math.atan2(court.x - source.x, court.z - source.z) - source.yaw
      const centre = source.yaw + 0.57 * Math.atan2(Math.sin(turn), Math.cos(turn))
      for (let j = 0; j < 6; j++) {
        const side = j % 2 ? 1 : -1
        const tier = Math.floor(j / 2)
        const u = side * (0.519 + tier * 0.71 + 0.08 * (random() - 0.5))
        const d = 0.268 + 0.183 * random()
        const start = {
          x: source.x + cs * u - sn * d,
          z: source.z - sn * u - cs * d,
          y: WALL_HEIGHT - 0.073 + 0.21 * random(),
        }
        flight.push({
          start,
          born: time + 0.041 + index * 0.227 + j * 0.037 + 0.026 * random(),
          angle: centre + side * (0.131 + 0.287 * tier + 0.227 * (random() - 0.5)),
          speed: 6.33 + 2.86 * random(),
          lift: 2.71 + 2.19 * random(),
          bend: side * (0.68 + random() * 0.731),
          phase: random() * tau,
          size: 0.899 + random() * 0.161,
        })
      }
    }
    spaceFlight(flight, time)
    if (this.paths.length + flight.length > limit) this.paths.splice(0, this.paths.length + flight.length - limit)
    this.paths.push(...flight)
  }

  render(t: number, warm: boolean) {
    if (!warm && !this.paths.length && !this.flock.mesh.isEnabled()) return
    const eye = this.scene.activeCamera!.position
    while (this.paths.length && t - this.paths[0].born >= 7.2) this.paths.shift()
    if (warm) this.flock.add({ x: 0, y: -22, z: 0 }, 1, 1, 1, 0xffffff)
    for (const bird of this.paths) {
      if (t <= bird.born) continue
      const p = flightAt(bird, t)
      if (p.size <= 0.01 || distanceSq(p, eye) > 75 ** 2) continue
      this.flock.slot = p.phase
      Quaternion.RotationYawPitchRollToRef(p.heading, p.pitch, p.bank, this.turn)
      const trim = Math.round(127.5 * (1 + clamp(p.bank, -1, 1)))
      const dye = Math.round(127 + 116 * Math.sin(bird.phase))
      this.flock.add(p, p.size, p.size, p.size, (Math.round(p.effort * 255) << 16) | (trim << 8) | dye, this.turn)
    }
    const sky = weatherAt(t)
    this.climate[0] = sky.moon
    this.climate[1] = sky.rain
    this.climate[2] = sky.wet
    this.climate[3] = sky.flash
    this.flock.flush()
  }
}
