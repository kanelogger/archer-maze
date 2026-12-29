import {expect, it} from 'vitest'
import {DROP_DELAY, GRAVITY, STEP, VISION} from '../config/balance'
import {GameSimulation} from '../core/GameSimulation'
import {hasLineOfSight} from '../core/collision'
import {center} from '../core/maze'
import {distanceSq} from '../core/math'
import {maxRecall, recall, recallTarget, resonate, touchesGem} from '../core/Resonance'
import {chimeFlight} from '../core/Courtyard'
import type {Arrow, Crystal} from '../core/types'
import {DuelView} from '../lan/DuelView'
import {trailPoint} from '../scene/Effects'

const match=()=>{
  const g=new GameSimulation(42,false,'archer',[{name:'月',role:'archer'},{name:'萤',role:'archer'}])
  g.crystals.length=g.orbs.length=0
  const [a,b]=g.actors
  const gem:Crystal={id:111,value:1,x:a.x,z:a.z+4.5,age:1,natural:true}
  const arrow:Arrow={id:234,damage:2,x:a.x,y:.73,z:a.z+4.08,
    charged:true,owner:a.id,life:a.deaths,age:.09,velocity:{x:0,y:.3,z:48}}
  return {g,a,b,gem,arrow}
}

it('uses a continuous 3D sweep, blocked by the contact endpoint and by height',()=>{
  const {gem,arrow}=match()
  const end={...arrow,z:arrow.z+.84}
  expect(touchesGem(arrow,end,gem,1)).toBe(true)
  expect(touchesGem(arrow,{...arrow,z:arrow.z+.02},gem,1)).toBe(false)
  expect(touchesGem({...arrow,y:1.6},{...end,y:1.5},gem,1)).toBe(false)
  expect(touchesGem(arrow,end,{...gem,x:gem.x+.39},1)).toBe(false)
})

it('draws only loose everyday shards, up to three per arrow, once per life',()=>{
  const {g,a,gem,arrow}=match()
  const end={...arrow,z:arrow.z+.84}
  const excluded:Crystal[]=[
    {...gem,natural:false,age:DROP_DELAY-.01},
    {...gem,chime:true,age:chimeFlight-.01},
    {...gem,value:5,natural:false},
  ]
  const loose=Array.from({length:6},(_,i)=>({...gem,id:gem.id+4+i}))
  const list=[...excluded,...loose]
  for(const invalid of [{...arrow,charged:false},{...arrow,life:1}]){
    resonate(g.maze,list,invalid,end,a,1)
    expect(list.some(c=>c.pull)).toBe(false)
  }
  for(let i=0;i<3;i++)resonate(g.maze,list,arrow,end,a,1)
  expect(excluded.some(c=>c.pull)).toBe(false)
  expect(arrow.recalled).toBe(maxRecall)
  expect(loose.filter(c=>c.pull)).toHaveLength(3)
})

it('conserves the ledger and lets a rival intercept a travelling shard',()=>{
  for(const intercept of [false,true]){
    const {g,a,b,gem,arrow}=match()
    g.crystals.push(gem)
    g.arrows.push(arrow)
    const before=structuredClone(g.ledger)
    g.stepDuel([])
    expect(gem.pull).toMatchObject({id:a.id,started:g.time})
    expect(a.xp).toBe(10)
    g.arrows.length=0
    if(intercept){ b.x=gem.x+1.2; b.z=gem.z }
    for(let i=0;i<35;i++)g.stepDuel([])
    expect(g.crystals).toHaveLength(0)
    expect(a.xp).toBe(intercept?10:11)
    expect(b.xp).toBe(intercept?11:10)
    expect(g.ledger).toEqual(before)
  }
})

it('breaks the pull at a corner, on death, or after the time or distance limit',()=>{
  const {g,a,gem}=match()
  const c=g.maze.open.map(center).find(c=>distanceSq(a,c)<VISION**2 && !hasLineOfSight(g.maze,a,c))!
  expect(c).toBeTruthy()
  recall(gem,a,.5)
  expect(recallTarget(gem,g.maze,g.actors,1)).toBe(a)
  for(const actor of [{...a,...c},{...a,hp:0},{...a,deaths:1},{...a,z:a.z+40}]){
    recall(gem,a,.5)
    expect(recallTarget(gem,g.maze,[actor],1)).toBeUndefined()
    expect(gem.pull).toBeUndefined()
  }
  recall(gem,a,.5)
  expect(recallTarget(gem,g.maze,g.actors,2.3)).toBeUndefined()
})

it('projects the host pull to the guest and clears it on the same object',()=>{
  const {g,a,gem}=match()
  recall(gem,a,0)
  const initial={actors:g.actors,crystals:[gem],orbs:[],arrows:[],tick:0,events:[]}
  const guest=new DuelView(42,1,structuredClone(initial))
  const stone=guest.crystals[0]
  expect(stone.pull?.id).toBe(1)
  expect(gem.pull?.id).toBe(0)
  delete gem.pull
  guest.receive({...initial,tick:2},()=>{})
  expect(guest.crystals[0]).toBe(stone)
  expect(stone.pull).toBeUndefined()
})

it.each([0,1,2])('only flesh damage from a full shot interrupts drawing with %i armour',armor=>{
  const {g,b,arrow}=match()
  b.armor=armor
  b.armorTime=1
  b.charge=.24
  b.charging=true
  g.arrows.push({...arrow,z:b.z-1})
  g.stepDuel([undefined,{draw:true,release:false,move:{x:0,z:0},yaw:b.yaw,pitch:b.pitch}])
  expect(b.hp).toBe(3+armor)
  expect(b.charging).toBe(armor===2)
  expect(b.cooldown).toBe(armor===2?0:.19)
  const hit=g.events.find(e=>e.type==='hurt')!
  expect(hit.arrival).toBeGreaterThan(0)
  expect(hit.arrival).toBeLessThan(1)
  const t=(1-hit.arrival!)*STEP
  const contact=trailPoint(hit.flight!,t)
  expect(contact.x).toBeCloseTo(hit.hit!.x,8)
  expect(contact.z).toBeCloseTo(hit.hit!.z,8)
  expect(Math.abs(contact.y-hit.hit!.y)).toBeLessThanOrEqual(GRAVITY*STEP*STEP/8+1e-9)
})

it('records exactly one fractional flight for a killing hit, across both seats',()=>{
  const {g,b,arrow}=match()
  const guest=new DuelView(42,1,structuredClone({actors:g.actors,crystals:[],orbs:[],arrows:[],tick:0,events:[]}))
  b.hp=1
  g.arrows.push({...arrow,z:b.z-1})
  g.stepDuel([])
  expect(g.events.map(e=>e.type)).toEqual(['hurt','kill'])
  expect(g.events.filter(e=>e.flight)).toHaveLength(1)
  expect(g.events[1].arrival).toBe(g.events[0].arrival)
  guest.receive(structuredClone({actors:g.actors,crystals:g.crystals,orbs:[],arrows:[],tick:1,events:[{tick:1,events:g.events}]}),()=>{})
  expect(guest.events[0].flight?.owner).toBe(1)
  expect(guest.events[0].actor).toBe(0)
})

it('zeros the existing sight ray on the gem plane only when fully drawn and no actor is targeted',()=>{
  const {g,a,b,gem}=match()
  const eye={x:a.x+.71,y:1.36,z:a.z-1.4}
  gem.x=eye.x
  a.yaw=0
  a.pitch=Math.atan2(.68-eye.y,gem.z-eye.z)
  g.crystals.push(gem)
  expect(g.sight(a,.6,eye).shard).toBeUndefined()
  const aimed=g.sight(a,.65,eye)
  expect(aimed.shard).toBe(true)
  expect(aimed.target.x).toBeCloseTo(eye.x,9)
  expect((aimed.target.y-eye.y)/(aimed.target.z-eye.z)).toBeCloseTo(Math.tan(a.pitch),9)
  expect(aimed.target.z).toBeCloseTo(gem.z,1)
  b.x=eye.x
  b.z=a.z+6.4
  expect(g.sight(a,.65,eye).shard).toBeUndefined()
  b.x+=2
  gem.x+=.41
  expect(g.sight(a,.65,eye).shard).toBeUndefined()
})
