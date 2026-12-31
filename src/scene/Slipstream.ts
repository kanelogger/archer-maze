import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { STEP } from '../config/balance'
import { stepIndex, stepTicks } from '../core/Footing'
import { maxKickTicks } from '../core/WallStep'
import { hasLineOfSight } from '../core/collision'
import { clamp, distanceSq } from '../core/math'
import { wetnessAt } from '../core/StoneSurface'
import type { Actor, GameEvent, Maze, Vec3 } from '../core/types'
import type { Lighting } from './Lighting'
import type { Rain } from './Rain'

const sheets = 6
const rows = stepTicks + maxKickTicks + 2
const vertices = 8 * sheets * rows * 2
const lifetime = .39
const fade = (x: number) => {
  const u = clamp(x, 0, 1)
  return u * u * (3 - 2 * u)
}

interface Sample extends Vec3 {
  time: number
  dx: number
  dz: number
  distance: number
  speed: number
  pool: number
}

// Use measured, post-collision samples. A predicted line to a nominal end
// point would pass through stone, and would not reproduce a sliding turn.
export class StepPath {
  readonly points: Sample[] = []
  private previousSplash = -1
  private active = false
  scale = 1
  jade = false

  reset() {
    this.points.length = 0
    this.active = false
    this.previousSplash = -1
  }

  begin(event: GameEvent, actor: Actor, time: number) {
    this.reset()
    this.active = true
    this.scale = actor.scale
    this.jade = actor.armor > 0
    this.points.push({
      x: event.x, y: event.y ?? actor.y, z: event.z, time: time - STEP,
      dx: Math.sin(event.yaw ?? 0), dz: Math.cos(event.yaw ?? 0), distance: 0, speed: 1, pool: 0,
    })
  }

  kick(event:GameEvent,actor:Actor,time:number) {
    const p=this.points.at(-1)
    if(!p || time-p.time>lifetime || distanceSq(event,p)>1 || this.points.length>=rows-1) {
      this.begin(event,actor,time)
      return
    }
    // Keep the inbound ribbon. The next strip starts on the same wall
    // contact, so it cannot span the corner as a diagonal shortcut.
    this.active=true
    this.points.push({
      x:event.x, y:event.y??actor.y, z:event.z, time,
      dx:Math.sin(event.yaw??actor.yaw),dz:Math.cos(event.yaw??actor.yaw),
      distance:p.distance+Math.sqrt(distanceSq(event,p)),speed:.88,pool:0,
    })
  }

  advance(actor: Actor, time: number, wet: number) {
    if (!this.points.length) return
    const last = this.points[this.points.length - 1]
    if (time - last.time > lifetime || !actor.hp) {
      this.reset()
      return
    }
    if (!this.active) return
    const k = stepIndex(actor)
    if (k < 0 || this.points.length === rows) {
      this.active = false
      return
    }
    const dx = actor.x - last.x, dz = actor.z - last.z
    const travel = Math.hypot(dx, dz)
    // A network snapshot can cover two ticks. Ignore its duplicate
    // presentation and never draw a link across a teleport or a respawn.
    if (travel > .99) {
      this.reset()
      return
    }
    if (travel < .02) return
    const pool = actor.y > 0 || actor.vy !== 0 ? 0 : wetnessAt(actor.x, actor.z, wet)
    const point = {
      x: actor.x, y: actor.y, z: actor.z, time, dx: dx / travel, dz: dz / travel,
      distance: last.distance + travel, speed: clamp(travel / Math.max(1/60,time-last.time) / 24, .16, 1), pool,
    }
    this.points.push(point)
    if (pool < .22 || point.distance - this.previousSplash < .78) return
    this.previousSplash = point.distance
    return point
  }
}

const vertexSource = `
precision highp float;
attribute vec3 position;
attribute vec4 color;
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
varying vec4 trail;
void main() {
  trail=color;
  float range=distance(cameraPosition,position);
  trail.z*=smoothstep(.71,1.58,range)*(1.-smoothstep(11.,19.,range));
  gl_Position=viewProjection*vec4(position,1.);
}`

const fragmentSource = `
precision highp float;
varying vec4 trail;
void main(){
  float u=trail.x, v=trail.y;
  float layer=mod(trail.w,4.);
  float phase=6.25*u+1.13*layer;
  float line=v+.19*sin(phase)+.052*cos(2.7*phase+v);
  float edge=max(.02,fwidth(line));
  float w=max(.067,edge);
  float silver=exp2(-1.36*line*line/(w*w))*min(1.,.14/w);
  float wisp=exp2(-11.*line*line);
  float thread=v-.31-.14*sin(phase*.73);
  float second=exp2(-124.*thread*thread)*smoothstep(-.32,.64,cos(5.8*u+layer));
  float rolling=.5+.5*sin(23.*v+4.*u+sin(9.*u));
  float silk=exp2(-5.2*v*v)*(.075+.18*rolling*rolling);
  vec3 colour=layer<.5?vec3(.41,.78,1.):(layer<1.5?vec3(1.,.57,.195):vec3(.78,.91,1.));
  if(trail.w>3.5)colour=mix(colour,vec3(.085,1.,.63),.72);
  float variation=.70+.30*sin(2.15*u+layer*2.63);
  vec3 light=colour*(silk+.46*wisp+.49*second)+mix(colour,vec3(1.),.54)*silver*variation;
  gl_FragColor=vec4(light,trail.z*(1.-smoothstep(.72,1.,abs(v))));
}`

/** Two curling sheets off the boots, two fine ribbons of reflected gold
 * and two faster-decaying shoulder filaments. One bounded dynamic draw,
 * disabled between steps. The short lifetime fits the film's lead-in. */
export class Slipstream {
  private readonly paths = Array.from({length:8}, () => new StepPath())
  private readonly xyz = new Float32Array(vertices * 3)
  private readonly colour = new Float32Array(vertices * 4)
  private readonly mesh: Mesh
  private used = 0

  constructor(private scene: Scene, private maze: Maze) {
    const data = new VertexData()
    data.positions = this.xyz
    data.colors = this.colour
    const indices: number[] = []
    for (let i = 0; i < vertices; i += 2 * rows) {
      for (let j = i; j < i + 2 * stepTicks; j += 2) indices.push(j,j+1,j+2, j+2,j+1,j+3)
    }
    data.indices = indices
    this.mesh = new Mesh('flash step wake', scene)
    data.applyToMesh(this.mesh, true)
    const mat = new ShaderMaterial('silver wake', scene, {vertexSource,fragmentSource}, {
      attributes: ['position','color'], uniforms: ['viewProjection','cameraPosition'], needAlphaBlending: true,
    })
    mat.alphaMode = Constants.ALPHA_ADD
    mat.disableDepthWrite = true
    mat.backFaceCulling = false
    this.mesh.material = mat
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.isPickable = false
    this.mesh.doNotSyncBoundingInfo = true
    this.mesh.setEnabled(false)
  }

  reset() {
    for (const path of this.paths) path.reset()
    this.mesh.setEnabled(false)
  }

  event(e: GameEvent, a: Actor, time: number) {
    if (e.type === 'evade') this.paths[e.actor].begin(e, a, time)
    else if (e.type === 'kick') this.paths[e.actor].kick(e,a,time)
    else if (e.type === 'kill' || e.type === 'respawn') this.paths[e.actor].reset()
  }

  step(actors: readonly Actor[], time: number, wet: number, light: Lighting, rain: Rain) {
    const eye = this.scene.activeCamera?.position
    for (const a of actors) {
      const point = this.paths[a.id].advance(a, time, wet)
      if (!point || !eye || distanceSq(eye, point) > 13 ** 2) continue
      if (a.id && (!hasLineOfSight(this.maze, actors[0], point) || !hasLineOfSight(this.maze, eye, point))) continue
      const energy = (.34 + .73 * point.pool) * (.5 + .65 * point.speed)
      light.waterStrike(point, time, energy)
      const side = Math.floor(point.distance) % 2 ? -1 : 1
      rain.splash(point, time, energy, -a.vx*.48 + point.dz*side*9, -a.vz*.48 - point.dx*side*9)
    }
  }

  render(actors: readonly Actor[], time: number) {
    const eye = this.scene.activeCamera!.position
    let cursor = 0
    for (const actor of actors) {
      const path = this.paths[actor.id], points = path.points
      if (points.length < 2 || !actor.hp || distanceSq(eye,actor) > 21 ** 2) continue
      if (actor.id && (!hasLineOfSight(this.maze, actors[0], actor) || !hasLineOfSight(this.maze, eye, actor))) continue
      const last = points[points.length - 1]
      const tail = 1 - fade((time - last.time) / .26)
      if (tail <= 0) continue
      const base = cursor
      for (const [index, p] of points.entries()) {
        const age = Math.max(0, time - p.time), scale = path.scale
        const head = p.time > time
        const pos = head ? actor : p
        const x = pos.x, y = pos.y, z = pos.z
        const u = p.distance
        const start = fade(u / .72)
        const end = fade((last.distance - u + .21) / .82)
        const visible = !actor.id || hasLineOfSight(this.maze, actors[0], p) && hasLineOfSight(this.maze, eye, p)
        const energy = visible ? start * end * tail * Math.sqrt(p.speed) * (actor.id ? .7 : 1) : 0
        for (let sheet = 0; sheet < sheets; sheet++) {
          const side = sheet % 2 ? -1 : 1
          const layer = sheet >> 1
          const life = layer === 2 ? .216 : lifetime
          const fadeOut = 1 - fade(age / life)
          const phase = .97*u + side*1.09 + layer*2.37 - age*3.1
          const curl = Math.sin(phase)
          const upper = layer === 2
          const lift = upper ? 1.13 + .186*curl : layer ? .538 + .279*curl : .149 + .097*curl
          const flank = (upper ? .29 : layer ? .213 : .224) + .064*Math.cos(phase) + age*(upper ? .58 : 1.21)
          const span = (upper ? .085 : layer ? .105 : .176) * scale * (.35+.65*start)*(.81+.27*curl)
          const height = y + scale*lift + age*(upper ? .46 : .62 + .83*p.pool)
          const intensity = energy * fadeOut * (upper ? .60 : layer ? .84 : .71+.45*p.pool)
          for (let edge = 0; edge < 2; edge++) {
            const i = base + 2*(sheet*rows + index) + edge
            const v = edge ? 1 : -1
            const radius = side*(scale*flank + span*v*(upper ? .63 : .88))
            this.xyz[i*3] = x + p.dz*radius
            this.xyz[i*3+1] = Math.max(.018,height + span*v*(upper ? .92 : .56))
            this.xyz[i*3+2] = z - p.dx*radius
            this.colour[i*4] = u
            this.colour[i*4+1] = v
            this.colour[i*4+2] = intensity
            this.colour[i*4+3] = layer + (path.jade ? 4 : 0)
          }
        }
      }
      // Collapse unused quads at the latest cross-section. A zero-filled
      // last pair would stretch one triangle all the way to world origin.
      for (let sheet = 0; sheet < sheets; sheet++) {
        const i = base + (sheet * rows + points.length) * 2
        for (let j = i; j < base + (sheet + 1)*rows*2; j++) {
          this.xyz.copyWithin(j*3, (i-1)*3, i*3)
          this.colour[j*4+2] = 0
        }
      }
      cursor += sheets * rows * 2
    }
    this.mesh.setEnabled(cursor > 0)
    if (!cursor) return
    if (cursor < this.used) this.xyz.fill(0, cursor*3, this.used*3)
    this.used = cursor
    this.mesh.updateVerticesData('position',this.xyz)
    this.mesh.updateVerticesData('color',this.colour)
  }
}
