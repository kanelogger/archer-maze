import type { Scene } from '@babylonjs/core/scene'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import type { GameSimulation } from '../core/GameSimulation'
import { center } from '../core/maze'
import { clamp, distanceSq, rng } from '../core/math'
import { weatherAt, windAt } from '../core/Weather'
import type { GameEvent, Vec3 } from '../core/types'
import { Batch } from './Batch'

type Point = [number, number, number]
const tau = 2*Math.PI

// Body, throat, tapered bill, retrices and a pair of articulated wings.
// Local +Z is the bill. Feather roots follow the ulna; the unsupported
// primaries lag the wrist and separate as the outer wing fans on the upstroke.
function corvid(scene: Scene) {
  const v: number[] = [], indices: number[] = [], feathers: number[] = []
  const add = (p: Point, wing=0, tip=0, tone=.4) => {
    const i = v.length/3
    v.push(...p)
    feathers.push(wing, tip, tone)
    return i
  }
  const strip = (i: number, j: number) => indices.push(i,j,i+1,j,j+1,i+1)
  const chest = [
    [-.198, .006, .019, .016],[-.111, -.011, .064, .057], [.021, 0, .079, .078],
    [.116, .018,.067,.075],[.158,.056,.053,.061],[.23,.067,.052,.048],
    [.257,.062,.033,.029],[.281,.059,.024,.017],[.329,.043,.002,.003],
  ]
  for (let row=0;row<chest.length;row++) {
    const [z,y,rx,ry] = chest[row]
    for(let j=0;j<=9;j++){
      const a=j*tau/9
      const k=add([Math.cos(a)*rx,y+Math.sin(a)*ry,z],0,0,(row>5?.59:.53)+.15*Math.sin(a))
      if (row && j) strip(k-11,k-1)
    }
  }
  const feather=(root:Point, tip:Point, side:number, dx:number, dz:number, light:number) => {
    const a=add([root[0]-dx,root[1],root[2]-dz],side,0,light)
    add([root[0]+dx,root[1],root[2]+dz],side,0,light)
    const b=add([tip[0]-.29*dx,tip[1],tip[2]-.4*dz],side,1,light*.83)
    add([tip[0]+.74*dx,tip[1],tip[2]+.55*dz],side,1,light*.81)
    strip(a,b)
  }
  for (let n=-4; n<=4; n++) feather([.006*n,.006,-.095],[.024*n,.029,-.349+.016*Math.abs(n)],0,.019,0,.62)
  for (const s of [-1,1]) {
    let previous=0
    for(const [x,y,lead,trail] of [
      [.039,.025,.1,-.104],[.13,.047,.092,-.134],[.234,.044,.122,-.106],
      [.324,.061,.092,-.091],[.438,.034,.082,-.04],[.538,.021,.057,.024],
    ]){
      const first=add([s*x,y,lead],s,0,.89)
      add([s*x,y-.017,trail],s,.48,.39)
      if(previous)strip(previous,first)
      previous=first
    }
    for(let j=0; j<9;j++) {
      const span=.065+.032*j
      feather([s*span,.025,-.046],[s*(span+.034),.012,-.17+.025*j/9],s,.025,0,.49+.04*(j%3))
    }
    for(let j=0;j<9;j++){
      const a=.305-j*.157
      const r=.286-.106*Math.pow(j/9,2)
      const tip:Point=[s*(.335+r*Math.cos(a)),.016-.006*j,.013+r*Math.sin(a)]
      feather([s*.331,.033,.068-.018*j],tip,s,.038*Math.sin(a),-.036*Math.cos(a),.53+.047*(j%3))
    }
  }
  const mesh=new Mesh('ravens',scene)
  const data=new VertexData()
  data.positions=v
  data.indices=indices
  data.applyToMesh(mesh)
  mesh.setVerticesData('plumes',feathers,false,3)
  return mesh
}
const vertexSource=`
precision highp float;
attribute vec3 position, plumes;
#include<instancesDeclaration>
uniform mat4 viewProjection;
uniform vec3 cameraPosition;
uniform vec3 haze, moon;
uniform float flash;
varying vec3 shade;
void main() {
  #include<instancesVertex>
  float phase = instanceColor.a;
  float effort = instanceColor.r;
  float near = abs(position.x);
  vec3 p=position;
  if(plumes.x!=0.){
    float arm=max(0.,near-.053);
    float hand=max(0.,near-.294);
    float elbow=arm-hand;
    float wing=.125 + effort*(.88*sin(phase)+.19*sin(phase*2.-.52));
    float wrist=.027 + effort*(1.19*sin(phase-.754)-.42*max(0.,cos(phase)));
    float flare=plumes.y*effort;
    p.y+=sin(wing)*elbow+sin(wrist)*hand-.034*flare*cos(phase-1.3);
    p.x=plumes.x*(.053+cos(wing)*elbow+cos(wrist)*hand*(1.-.22*flare));
    p.z-=.09*effort*arm*cos(phase)+.086*flare*max(.0,cos(phase));
  }else{
    p.y-=.026*effort*sin(phase-.73)+.028*plumes.y*cos(phase);
  }
  vec3 worldPoint=(finalWorld*vec4(p,1.)).xyz;
  vec3 ray=worldPoint-cameraPosition;
  float r=length(ray);
  float glint=pow(max(.0,dot(moon,normalize(ray))),6.);
  float mist=1.-exp(-.00031*r*r);
  shade=mix(vec3(.029,.043,.071)*(.39+plumes.z)+vec3(.077,.106,.152)
    *plumes.z*plumes.z*(.37+glint+.61*flash),haze,mist);
  gl_Position=viewProjection*vec4(worldPoint,1.);
}`
const fragmentSource=`
precision highp float;
varying vec3 shade;
void main(){gl_FragColor=vec4(shade,1.);}
`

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
const ease = (u: number) => u*u*(3-2*u)

/** Analytic turns allow deterministic seek, including the delayed launch
 * of each follower. The birds bank into a turn, then fan out downwind. */
export function flightAt(f: Flight, t: number) {
  const a = clamp(t - f.born, 0, 7.2)
  const spread = a/.78
  const rate = 1-Math.exp(-spread)
  const travel = f.speed*(a-.64*rate)
  const heading = f.angle+f.bend*rate
  const sweep = heading - f.bend * .53 * rate * Math.exp(-.56*a)
  const breeze = windAt(f.born)
  const drift = .42*a*rate
  const climb = f.lift*(.44*a+ .67*(1-Math.exp(-a*2.8)))
  const phase = f.phase+tau*(2.52*a+1.39*rate)
  const size = f.size*ease(clamp(a*6,0,1))*ease(clamp(7.2-a,0,1))
  return {
    x:f.start.x+Math.sin(sweep)*travel+breeze.x*drift,
    y:f.start.y+climb-.037*Math.sin(phase)+rate*.34*Math.cos(f.phase+1.65*a),
    z:f.start.z+Math.cos(sweep)*travel+breeze.z*drift,
    heading,phase,size,
    pitch:-Math.atan2(f.lift*(.44+1.87*Math.exp(-2.8*a)),f.speed*(1-.82*Math.exp(-spread))),
    bank:-.59*f.bend*rate*Math.exp(-.49*a)+.12*Math.cos(a*1.65+f.phase),
    effort:1-.87*ease(clamp((a-1.48-.31*Math.sin(f.phase))*1.18,0,1)),
  }
}

export class Ravens {
  private readonly flock
  private readonly paths: Flight[] = []
  private readonly turn = Quaternion.Identity()
  private next = 0

  constructor(private scene:Scene,private game:GameSimulation,moon:Vec3) {
    const mat=new ShaderMaterial('raven plumage',scene,{vertexSource,fragmentSource},{
      attributes:['position','plumes'],
      uniforms:['world','viewProjection','cameraPosition','moon','haze','flash'],
    })
    mat.setVector3('moon',moon)
    mat.setColor3('haze',scene.fogColor)
    mat.backFaceCulling=false
    this.flock=new Batch(corvid(scene),mat,limit)
  }

  capture(){return {next:this.next,paths:this.paths.slice()}}
  resetFilm(snapshot?:ReturnType<Ravens['capture']>){
    this.paths.length = 0
    this.next = snapshot?.next??0
    if(snapshot)this.paths.push(...snapshot.paths)
  }

  event(e:GameEvent){
    if(e.type!=='chime' || e.plaza===undefined || this.game.time<this.next)return
    this.next=this.game.time+.9
    const random=rng(0xc4a51^this.game.tick^e.plaza)
    const square=center(this.game.maze.plazas[e.plaza])
    const yaw=e.yaw??0
    // Start just behind the coping. The birds clear its inner edge on
    // their first upstroke. No distant AI position is needed or exposed.
    const x=Math.sin(yaw),z=Math.cos(yaw)
    const count = 16+Math.floor(random()*7)
    for(let i=0;i<count;i++){
      const side=i%2 ? 1 : -1
      const u=side*(.35+random()*5.56)
      const offset=6.92+random()*.77
      const start={x:square.x+z*u-x*offset, z:square.z-x*u-z*offset,y:3.86+random()*.74}
      if(this.paths.length===limit) this.paths.shift()
      this.paths.push({
        start,born:this.game.time+.025+i*.032+random()*.109,
        angle:yaw-1.07*side+.49*(random()-.5), speed:5.5+random()*4.6,
        lift:2.66+random()*3.13, bend:side*(1.26+random()*.91),
        phase:random()*tau, size:.75+random()*.44,
      })
    }
  }

  render(t:number,warm:boolean) {
    const eye=this.scene.activeCamera!.position
    while(this.paths.length && t-this.paths[0].born>=7.2) this.paths.shift()
    if (warm) this.flock.add({x:0,y:-22,z:0},1,1,1,0xffffff)
    for(const bird of this.paths){
      if(t<=bird.born)continue
      const p=flightAt(bird,t)
      if(p.size<=.01 || distanceSq(p,eye)>75**2)continue
      this.flock.slot=p.phase
      Quaternion.RotationYawPitchRollToRef(p.heading,p.pitch,p.bank,this.turn)
      this.flock.add(p,p.size,p.size,p.size,Math.round(p.effort*255)<<16,this.turn)
    }
    this.flock.mat.setFloat('flash',weatherAt(t).flash)
    this.flock.flush()
  }
}
