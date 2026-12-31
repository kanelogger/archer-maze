import { expect, it } from 'vitest'
import { BASE_HP, HEIGHT, JUMP_HEIGHT, MAX_CHARGE, STEP, WALL_HEIGHT } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { displacement, plant, stepCooldown, stepReady, stepIndex, strideAt, stepLength, stepTicks } from '../core/Footing'
import { createActor } from '../core/combat'
import { cell, center } from '../core/maze'
import { visibleFaces } from '../core/Courtyard'
import type { Actor, Command, Role } from '../core/types'

const idle:Command={move:{x:0,z:0},yaw:0,pitch:0,draw:false,release:false}
const cut={...idle,pressed:true,held:true}
function square(role:Role='assassin'){
  const g=new GameSimulation(42,false,role,[{role,name:'甲'},{role:'archer',name:'乙'}])
  const p=center(g.maze.plazas[0])
  const [a,b]=g.actors
  Object.assign(a,p,{yaw:0})
  Object.assign(b,{x:p.x,z:p.z+5,yaw:Math.PI})
  g.orbs.length=g.crystals.length=0
  return {g,a,b,p}
}
function fire(g:GameSimulation,p:Actor,delay=0,reverse=false){
  const sign=reverse?-1:1
  g.arrows.push({
    id:488,owner:1,x:p.x,y:1.27,z:p.z+sign*(.702+.54*delay),
    age:.15,damage:2,charged:true,velocity:{x:0,y:.1,z:-32.4*sign},
  })
}

it('keeps step readiness in sync with cooldown, death and the stagger threshold', () => {
  const { a } = square()
  expect(stepReady(a)).toBe(true)
  expect(stepReady({ ...a, stepCooldown: STEP })).toBe(false)
  expect(stepReady({ ...a, hp: 0 })).toBe(false)
  expect(stepReady({ ...a, stagger: 7 * STEP })).toBe(false)
  expect(stepReady({ ...a, stagger: 6 * STEP })).toBe(true)
})

it('integrates a measured step and keeps the draw, direction, speed budget and vulnerability',()=>{
  const {g,a,p}=square('archer')
  expect(Array.from({length:stepTicks},(_,i)=>strideAt(i)).reduce((x,y)=>x+y)).toBeCloseTo(stepLength,6)
  expect(strideAt(-1)).toBe(0)
  expect(strideAt(stepTicks)).toBe(0)
  for(let i=0;i<stepTicks;i++){
    g.stepDuel([{...idle,evade:true,move:{x:1,z:i?.7:0},yaw:i?1.28:0,draw:true}])
    expect(g.events.filter(e=>e.type==='evade')).toHaveLength(i?0:1)
    expect(a.invulnerable).toBe(0)
    expect(a.z).toBeCloseTo(p.z,7)
    expect(a.charge).toBeCloseTo((i+1)*STEP,6)
    expect(stepIndex(a)).toBe(i)
    expect(a.vx).toBeLessThan(26.1)
    expect(a.vx*STEP).toBeLessThan(.44)
  }
  expect(a.x-p.x).toBeCloseTo(stepLength,6)
  expect(a.yaw).toBe(1.28)
  for(let i=stepTicks;i<Math.round(stepCooldown/STEP);i++)
    g.stepDuel([{...idle,draw:true}])
  expect(a.charge).toBeCloseTo(MAX_CHARGE)
  g.stepDuel([{...idle,evade:true,release:true}])
  expect(g.events.map(e=>e.type)).toEqual(['evade','shot'])
  expect(g.arrows[0].charged).toBe(true)
  expect(a.z).toBeLessThan(p.z)
})

it('jumps above wall height without crossing masonry',()=>{
  const {g,a}=square()
  const site=visibleFaces(g.maze)[0]
  const nx=Math.sin(site.yaw), nz=Math.cos(site.yaw)
  Object.assign(a,site.point(0,0,a.radius+.02),{yaw:site.yaw+Math.PI})
  g.stepDuel([{...idle,jump:true}])
  expect(a.y).toBeGreaterThan(0)
  let apex=0
  for(let i=0;i<150;i++){
    g.stepDuel([{...idle,move:{x:-nx,z:-nz}}])
    apex=Math.max(apex,a.y)
    expect(g.maze.walls[cell(a)]).toBe(0)
    const q=site.point(0,0,0)
    expect((a.x-q.x)*nx+(a.z-q.z)*nz).toBeGreaterThanOrEqual(a.radius-1e-5)
  }
  expect(apex).toBeLessThan(WALL_HEIGHT)
  expect(apex + HEIGHT).toBeGreaterThan(WALL_HEIGHT)
  expect(apex).toBeGreaterThan(JUMP_HEIGHT - .15)
  expect(apex).toBeLessThanOrEqual(JUMP_HEIGHT+.01)
  expect(a.y).toBe(0)
})

it('stays on the open side of masonry including diagonals and does not spend a blocked step',()=>{
  const {g,a}=square()
  for(const site of visibleFaces(g.maze).slice(0,36)){
    const nx=Math.sin(site.yaw),nz=Math.cos(site.yaw)
    const run={...idle,move:{x:-nx,z:-nz},evade:true}
    const p=createActor(0,'甲',site.point(0,0,a.radius+.02),0)
    expect(plant(g.maze,p,run)).toBe(false)
    expect(p.stepCooldown).toBe(0)
    Object.assign(a,site.point(0,0,a.radius+.6),{stepCooldown:0})
    for(let i=0;i<stepTicks;i++){
      g.stepDuel([{...run,move:{x:-nx+.33*nz,z:-nz-.33*nx}}])
      expect(g.maze.walls[cell(a)]).toBe(0)
      const q=site.point(0,0,0)
      expect((a.x-q.x)*nx+(a.z-q.z)*nz).toBeGreaterThanOrEqual(a.radius-1e-5)
    }
  }
})

it('the advance and LAN preview use the same capped displacement',()=>{
  const {a,g}=square()
  expect(plant(g.maze,a,{...idle,move:{x:1,z:1},evade:true})).toBe(true)
  const d=displacement(a,{x:1,z:0},20)
  expect(d.x).toBeCloseTo(d.z)
  expect(Math.hypot(d.x,d.z)).toBeCloseTo(strideAt(0))
})

it('can turn one incoming head-on arrow by pressing at contact, and score a real return',()=>{
  const {g,a,b}=square()
  fire(g,a,3)
  g.stepDuel([cut])
  for(let i=0;i<3;i++)g.stepDuel([idle])
  expect(g.events.map(e=>e.type)).toContain('deflect')
  expect(a.hp).toBe(BASE_HP)
  expect(a.parry).toBe(0)
  expect(g.arrows[0]).toMatchObject({owner:0,damage:1,returned:true})
  expect(g.arrows[0].velocity.z).toBeCloseTo(25.27,1)
  for(let i=0;i<15;i++)g.stepDuel([])
  expect(b.hp).toBe(BASE_HP-1)
  expect(g.history.deflections).toBe(1)
  expect(g.history.returnHits).toBe(1)
  expect(g.history.hits).toBe(0)
})

it.each(['early','rear','holding','second','reflected'])('does not parry an invalid attack (%s)',mode=>{
  const {g,a}=square()
  if(mode==='second')fire(g,a)
  fire(g,a,mode==='early'?8:0,mode==='rear')
  if(mode==='reflected')g.arrows[0].returned=true
  g.stepDuel([{...cut,pressed:mode!=='holding'}])
  for(let i=0;i<9;i++)g.stepDuel([idle])
  expect(a.hp).toBe(BASE_HP-2)
})

it('full draw pushes proportional to mass unless armour absorbs all the damage',()=>{
  for(const armor of [0,1,3]){
    const {g,a,p}=square('archer')
    Object.assign(a,{armor,armorTime:armor?4:0})
    fire(g,a)
    g.stepDuel([])
    for(let i=0;i<15;i++)g.stepDuel([])
    expect(a.z-p.z).toBeCloseTo(armor===3?0:-.67,5)
    expect(a.hp).toBe(BASE_HP-Math.max(0,2-armor))
    expect(a.stagger).toBe(0)
  }
})

it('crosses a full lane, with a front-loaded peak and a smooth return to a run', () => {
  const strides = Array.from({ length: stepTicks }, (_, k) => strideAt(k))
  expect(strides.reduce((sum, x) => sum + x, 0)).toBeCloseTo(5.6, 8)
  expect(stepTicks * STEP).toBeCloseTo(4 / 15, 8)
  expect(strides[0] / STEP).toBeGreaterThan(18)
  expect(strides.indexOf(Math.max(...strides))).toBeLessThan(stepTicks / 2)
  expect(Math.max(...strides)).toBeLessThan(.44)
  expect(strides.at(-1)! / STEP).toBeCloseTo(8.22, 1)
  expect(stepIndex({})).toBe(-1)
  expect(stepIndex({stepCooldown: stepCooldown - stepTicks * STEP})).toBe(-1)
})

it.each(['assassin', 'archer'] as const)('measures the same free step in eight directions, back and in the air for %s', role => {
  for (let i = -1; i < 8; i++) {
    const {g, a, b, p} = square(role)
    b.hp = 0
    b.respawn = 1
    const angle = i < 0 ? Math.PI : Math.PI * i / 4
    for (let tick = 0; tick < stepTicks; tick++) {
      g.stepDuel([{ ...idle, evade: tick === 0, jump: tick === 0 && i % 2 !== 0,
        move: i < 0 ? idle.move : {x: Math.sin(angle), z: Math.cos(angle)} }])
    }
    expect(a.x - p.x).toBeCloseTo(5.6 * Math.sin(angle), 6)
    expect(a.z - p.z).toBeCloseTo(5.6 * Math.cos(angle), 6)
    expect(a.y > 0).toBe(i % 2 !== 0)
    expect(a.invulnerable).toBe(0)
  }
})
