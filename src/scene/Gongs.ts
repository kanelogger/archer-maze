import type { Scene } from '@babylonjs/core/scene'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { GameSimulation } from '../core/GameSimulation'
import { STEP } from '../config/balance'
import { bellCooldown, gongRadius, type Gong } from '../core/Courtyard'
import { clamp, distanceSq } from '../core/math'
import type { GameEvent } from '../core/types'
import { Batch, material } from './Batch'
import type { Lighting } from './Lighting'

const turn = 2 * Math.PI

// Revolve the lip, dished brass, raised boss and two chased grooves as
// one piece. Measured in metres, with the centre boss on the collision face.
function vessel(scene: Scene) {
  const profile = [
    [.002, .021], [.055,.019], [.106,-.01], [.123,-.032],
    [.139,-.035], [.144,-.021], [.155,-.022], [.16,-.036],
    [.284,-.044], [.314,-.034], [.323,-.018], [.33,-.029],
    [.364,-.024], [.379,-.01], [.403,-.008], [.419,.012],
    [.439,.014], [gongRadius,-.004], [.44,-.058], [.401,-.083],
    [.002,-.086],
  ]
  const parts = 56
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [], normals: number[] = []
  for(let j=0;j<profile.length;j++) {
    const [r, depth] = profile[j]
    for(let i=0;i<=parts;i++) {
      const a=i*turn/parts
      // Very slight non-concentricity in the hammered bowl.
      const flicker = Math.sin(a*11+2*r)*Math.cos(19*a-4*r)
      positions.push(Math.sin(a)*r, Math.cos(a)*r, depth+.0019*flicker)
      uvs.push(i/parts, r*2.4)
      if (!j || !i) continue
      const n=j*(parts+1)+i, prev=n-parts-1
      indices.push(prev-1,n-1,n,prev-1,n,prev)
    }
  }
  VertexData.ComputeNormals(positions,indices,normals)
  const data=new VertexData()
  Object.assign(data,{positions,uvs,indices,normals})
  const mesh = new Mesh('bronze gongs', scene)
  data.applyToMesh(mesh)
  return mesh
}

export class Gongs {
  // A batch copies its pose immediately. Preserve the plate rotation
  // separately while submitting the many individual ticks around it.
  private readonly body = new Quaternion()
  private readonly accent = new Quaternion()
  private readonly point = new Vector3()
  private readonly plates
  private readonly metal
  private readonly inlay
  private readonly strikes = new Map<Gong,number>()

  constructor(private scene: Scene, private game: GameSimulation, light: Lighting, glow: GlowLayer) {
    this.plates = new Batch(vessel(scene),light.surface('brass'),16)
    this.plates.slot = 2
    this.metal = new Batch(CreateBox('gong fittings',{},scene),light.surface('iron'),144)
    const gold = material(scene,'hammered gold',.7)
    gold.disableLighting = true
    this.inlay = new Batch(CreateBox('gong inlay',{},scene),gold,512)
    light.cast(this.plates.mesh)
    glow.addIncludedOnlyMesh(this.inlay.mesh)
    glow.addIncludedOnlyMesh(this.plates.mesh)
  }

  capture(){return this.game.chimes.plates.map(g=>this.strikes.get(g)??-99)}
  resetFilm(times?:number[]){
    this.strikes.clear()
    times?.forEach((time,i)=>this.strikes.set(this.game.chimes.plates[i],time))
  }

  event(e: GameEvent) {
    if (e.type !== 'chime' && !(e.type==='impact'&&e.plaza!==undefined)) return
    const plate = this.game.chimes.plates.find(g => distanceSq(g,e)<.52**2)
    if (plate) this.strikes.set(plate,this.game.time)
  }

  render(t: number) {
    const eye = this.scene.activeCamera!.position
    const {chimes,tick} = this.game
    for(const g of chimes.plates){
      if (distanceSq(eye,g)>45*45) continue
      const age = t - (this.strikes.get(g) ?? -99)
      const amp = age > 0 ? Math.exp(-3.7*age) : 0
      const swing = .048 * amp * Math.sin(22.4*age)
      const wobble = .032 * amp * Math.sin(29.1*age)
      const yaw=g.yaw+wobble
      const nx=Math.sin(yaw),nz=Math.cos(yaw)
      const point=(u: number,v: number,d: number) => this.point.set(
        g.x+u*nz+nx*(d+swing*v), g.y+v, g.z-u*nx+nz*(d+swing*v),
      )
      const spin=(yaw: number, tilt: number, roll: number) =>
        Quaternion.RotationYawPitchRollToRef(yaw, tilt, roll, this.accent)
      const available=chimes.available(g.plaza,tick)
      const progress = clamp((t-chimes.last[g.plaza]*STEP)/bellCooldown,0,1)
      const q=Quaternion.RotationYawPitchRollToRef(yaw,swing,0,this.body)
      this.plates.add(g,1,1,1,available ? 0xc18b48 : 0x705e41,q)
      for(const s of [-1,1]){
        this.metal.add(point(.284*s,.392,-.05),.041,.236,.057,0x66513b,spin(yaw,0,-s*.153))
        this.metal.add(point(.303*s,.495,-.075),.093,.09,.119,0x956f43,q)
      }
      this.metal.add(point(0,.505,-.054),.817,.041,.054,0x493b31,q)
      const gold = available ? 0xffd371 : 0xa27a48
      const color = amp>.035 ? 0xffedbc : gold
      for(let j=0;j<24;j++){
        const a = turn*j/24
        const x=Math.sin(a), y=Math.cos(a)
        const marked = j / 24 < progress
        this.inlay.add(point(x*.383,y*.383,.001), .091,.012,.009,
          marked ? color : 0x453e32,spin(yaw,swing,-a))
        if(j%2)continue
        if (available || amp > .03)
          this.inlay.add(point(x*.225,y*.225,-.033), j%6===0?.031:.014,
            j%6===0?.117:.056,.012,color,spin(yaw,swing,-a))
      }
      this.inlay.add(point(0,0,.022),.066,.066,.015,available?0xffecae:0x504134,spin(yaw,swing,.7854))
    }
    this.plates.flush()
    this.metal.flush()
    this.inlay.flush()
  }
}
