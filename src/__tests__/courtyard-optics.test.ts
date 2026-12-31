import { describe, expect, it } from 'vitest'
import { standards, visibleFaces, type Face } from '../core/Courtyard'
import { GameSimulation } from '../core/GameSimulation'
import { windAt } from '../core/Weather'
import { carvingSites } from '../scene/Carvings'
import { LampPose } from '../scene/LampPose'
import { windTravel } from '../scene/Rain'
import { wallFittings } from '../scene/WallFittings'

describe('lamp silhouettes',()=>{
  it('retains the nearest three complete articulated poses and never reuses a vanished joint',()=>{
    const g=new GameSimulation(42)
    const poses=new LampPose()
    const eye={x:0,z:0}
    const record=(id:number,count=15)=>{
      for(let i=0;i<count;i++)poses.joint(id,i,{x:id,y:i,z:id+i})
    }
    const distances=[4,8,19,3,5,1,2,6]
    g.actors.forEach((p,i)=>{
      p.x=distances[i]; p.z=0
      record(i,i===6?14:15)
    })
    g.actors[3].hp=0
    expect(poses.pack(g.actors,eye)).toBe(3*15*4)
    expect(poses.starts).toEqual([15,-1,-1,-1,30,0,-1,-1])
    expect(poses.packed.slice(13*4,13*4+3)).toEqual([5,13,18])
    record(6,14)
    record(2)
    expect(poses.pack(g.actors,eye)).toBe(0)
    expect(poses.starts.every(n=>n<0)).toBe(true)
    record(5)
    poses.reset()
    expect(poses.pack(g.actors,eye)).toBe(0)
  })
})

it('integrates gusts over the actual remaining fall and the earlier wall crossing',()=>{
  const curve:number[]=[]
  for(const t of [0,17.3,38.1,148.99,210,291]){
    expect(windTravel(t,curve)).toBe(curve)
    expect(curve).toHaveLength(28)
    for(const k of [0,2,4,7,13]){
      const end=(k-4)*.25
      const dt=end/256
      let x=0,z=0
      for(let j=0;j<256;j++) {
        const w=windAt(t+(j+.5)*dt)
        x+=w.x*dt
        z+=w.z*dt
      }
      expect(curve[k*2]).toBeCloseTo(x,4)
      expect(curve[k*2+1]).toBeCloseTo(z,4)
    }
    const later=windTravel(t+.25)
    for(let j=0;j<12;j++){
      expect(curve[2*(j+1)]-curve[10]).toBeCloseTo(later[2*j],8)
      expect(curve[2*(j+1)+1]-curve[11]).toBeCloseTo(later[2*j+1],8)
    }
  }
})

it('keeps the right wall, direction, drain position and signed shield tilt in the shadow attributes',()=>{
  const g=new GameSimulation(1)
  const {maze}=g
  const faces=visibleFaces(maze)
  const empty=faces.filter(f=>f.plaza<0)
  const wet=new Map([[empty[0],-.394],[empty[1],.522]])
  const sites=carvingSites(maze,{lamps:[],spawn:g.entrance},1,wet,empty.slice(30))
  const gate=empty[11]
  const attrs=wallFittings(maze,[gate],wet,sites)
  const count=maze.walls.reduce((n,f)=>n+Number(!!f),0)
  expect(attrs).toHaveLength(count*4)
  const read=(face:Face)=>{
    const wall=maze.walls.slice(0,face.wall).reduce((n,f)=>n+Number(!!f),0)
    const side=(Math.round(2*face.yaw/Math.PI)+4)%4
    const value=attrs[wall*4+side]
    return {kind:Math.floor(value/8192),offset:(value%8192)*.001-2.25}
  }
  for(const flag of standards(faces))expect(read(flag).kind).toBe(1)
  expect(read(gate).kind).toBe(2)
  for(const [face,x] of wet) expect(read(face).offset).toBeCloseTo(x,3)
  for(const site of sites){
    const {kind,offset}=read(site.face)
    if(site.kind==='shield') {
      expect(kind).toBe(5)
      expect(offset).toBeCloseTo(site.roll,3)
    }else if(site.kind==='lion')expect(kind).toBe(4)
  }
})
