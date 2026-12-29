import { expect, it } from 'vitest'
import { ARROW_RADIUS, CRYSTALS, STEP, WALL_HEIGHT } from '../config/balance'
import { bellCooldown, chimeFlight, crossings, gongDepth, type Gong } from '../core/Courtyard'
import { GameSimulation } from '../core/GameSimulation'
import { forward, rng } from '../core/math'
import { cell, center } from '../core/maze'
import type { GameEvent, Role } from '../core/types'
import { DuelView } from '../lan/DuelView'
import { crystalPose } from '../scene/Crystal'

function match(role: Role, seed=42) {
  const g = new GameSimulation(seed, false, role, [{ name: '甲', role }, { name: '乙', role }])
  const plate = g.chimes.plates.find(g=>g.plaza===1 && Math.abs(g.yaw)>3) ?? g.chimes.plates[0]
  const yaw=plate.yaw+Math.PI
  const {x:dx,z:dz}=forward(yaw)
  const distance=role==='archer' ? 7.1 : 2.56
  const pitch=role==='archer' ? -.107 : -.21
  const [p,visitor]=g.actors
  Object.assign(p,{ x:plate.x-distance*dx-.86*dz,z:plate.z-distance*dz+.86*dx,yaw,pitch })
  Object.assign(visitor,center(g.maze.plazas[(plate.plaza+1)%3]))
  const cut={move:{x:0,z:0}, yaw, pitch, draw:false, held:true, release:false, pressed:true}
  return {g,p,visitor,plate,cut}
}
function impact(b: Gong) {
  const v=forward(b.yaw)
  return {x:b.x+v.x*(ARROW_RADIUS-gongDepth),y:b.y,z:b.z+v.z*(ARROW_RADIUS-gongDepth)}
}

it('gives every square a reachable bronze target, independent of spawn and client seat',()=>{
  for(let seed=0;seed<64;seed++){
    const {g}=match('archer',seed)
    expect(new Set(g.chimes.plates.map(p=>p.plaza))).toEqual(new Set([0,1,2]))
    for (const plate of g.chimes.plates){
      const p=impact(plate)
      expect(g.chimes.impact(p)).toBe(plate)
      expect(g.chimes.impact({...p,y:p.y+.6})).toBeUndefined()
      expect(g.maze.walls[cell(plate)]).toBe(0)
      const v=forward(plate.yaw)
      const cut: GameEvent={type:'slash',actor:0,x:plate.x+v.x*2,z:plate.z+v.z*2,yaw:plate.yaw+Math.PI}
      expect(g.chimes.slash(cut)).toBe(plate)
      expect(g.chimes.slash({...cut,yaw:plate.yaw})).toBeUndefined()
    }
    const bays=crossings(g.maze,g.actors[0],rng(seed))
    for(const b of bays) {
      expect(b.spring).toBeGreaterThan(WALL_HEIGHT)
      expect(cell(b)).toBe(b.cell)
    }
  }
})

it.each(['archer','assassin'] as const)('a real %s strike releases one batch, open to both players',role=>{
  const {g,plate,cut,p,visitor}=match(role)
  g.crystals.length=g.orbs.length=0
  if(role==='archer'){
    for(let i=0;i<43;i++) g.stepDuel([{...cut,draw:true}])
    g.stepDuel([{...cut,release:true,held:false}])
    for(let i=0;i<15 && !g.events.some(e=>e.type==='chime');i++)g.stepDuel([])
  }else g.stepDuel([cut])
  const event=g.events.find(e=>e.type==='chime')
  expect(event).toMatchObject({...plate,value:3,actor:0})
  expect(g.crystals).toHaveLength(3)
  expect(g.chimes.available(plate.plaza,g.tick)).toBe(false)
  expect(g.chimes.available(plate.plaza,g.tick+bellCooldown/STEP)).toBe(true)
  expect(g.ledger.natural).toBe(CRYSTALS.initial+3)
  expect(g.crystals.every(c=>c.chime&&c.natural)).toBe(true)
  for(let i=0;i<Math.floor(chimeFlight/STEP)-1;i++){
    g.stepDuel([])
    for(const crystal of g.crystals) {
      const pose=crystalPose(crystal,g.time)
      expect(g.maze.walls[cell(crystal)]).toBe(0)
      expect(pose.y).toBeLessThan(WALL_HEIGHT)
    }
    expect(visitor.xp+p.xp).toBe(20)
  }
  Object.assign(visitor,center(g.maze.plazas[plate.plaza]))
  for(let i=0;i<24;i++)g.stepDuel([])
  expect(visitor.xp).toBeGreaterThan(10)
  expect(p.xp).toBe(10)
  expect(g.ledger.natural).toBe(CRYSTALS.initial+3)
})

it('does not relocate a watched item to ring a bell under the population cap',()=>{
  const {g,p,plate,cut}=match('assassin')
  const c=center(g.maze.plazas[plate.plaza])
  g.orbs.length=0
  g.crystals.length=0
  for(let i=0;i<CRYSTALS.cap;i++)g.crystals.push({...c,id:500+i,value:1,natural:true,age:2})
  const accounting=g.ledger.natural
  g.stepDuel([cut])
  expect(g.crystals).toHaveLength(CRYSTALS.cap)
  expect(g.events.find(e=>e.type==='chime')?.value).toBe(0)
  expect(g.crystals.some(c=>c.chime)).toBe(false)
  expect(g.ledger.natural).toBe(accounting)
  expect(p.xp).toBe(10)
})

it('does not double spend simultaneous hits and projects the bell clock into the other seat',()=>{
  const {g,cut,p,visitor,plate}=match('assassin')
  const snapshot={actors:g.actors,arrows:g.arrows,crystals:g.crystals,orbs:g.orbs,tick:0,events:[]}
  const view=new DuelView(42,1,structuredClone(snapshot))
  Object.assign(visitor,{x:p.x+1.68,z:p.z,yaw:p.yaw})
  g.stepDuel([cut,cut])
  expect(g.events.filter(e=>e.type==='chime')).toHaveLength(1)
  view.receive(structuredClone({...snapshot,tick:1,events:[{tick:1,events:g.events}]}),()=>{})
  expect(view.chimes.last).toEqual(g.chimes.last)
  expect(view.chimes.available(plate.plaza,1)).toBe(false)
  expect(view.events.find(e=>e.type==='chime')?.actor).toBe(1)
  expect(view.crystals).toEqual(g.crystals)
})
