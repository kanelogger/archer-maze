import { expect, it } from 'vitest'
import { STEP } from '../config/balance'
import { stepCooldown, stepLength, stepTicks, strideAt } from '../core/Footing'
import { createActor } from '../core/combat'
import { StepPath } from '../scene/Slipstream'

function crossing() {
  const a = createActor(0,'actor',{x:69.75,z:51.75},0)
  a.stepCooldown=stepCooldown
  const path = new StepPath()
  path.begin({type:'evade',actor:0,x:a.x,z:a.z,y:0,yaw:0},a,STEP)
  return {path,a}
}

it('tracks the measured burst and leaves water disturbance only on the grounded path', () => {
  const dry=crossing(),wet=crossing(),jump=crossing()
  const contacts=[0,0,0]
  for (let k=0;k<stepTicks;k++) {
    for (const [i,{a,path}] of [dry,wet,jump].entries()) {
      a.z+=strideAt(k)
      a.stepCooldown=stepCooldown-k*STEP
      if (i===2) a.y=1.1
      if(path.advance(a,STEP*(k+1),i===0?0:1))contacts[i]++
      expect(path.points.at(-1)).toMatchObject({x:a.x,y:a.y,z:a.z})
    }
  }
  expect(contacts[0]).toBe(0)
  expect(contacts[1]).toBeGreaterThanOrEqual(2)
  expect(contacts[2]).toBe(0)
  expect(wet.path.points.at(-1)?.distance).toBeCloseTo(stepLength,7)
  wet.path.advance(wet.a,1,1)
  expect(wet.path.points).toHaveLength(0)
})

it('does not invent motion on wall contact or bridge a respawn, and accepts a two-tick LAN step',()=>{
  const {path,a}=crossing()
  path.advance(a,STEP,1)
  expect(path.points).toHaveLength(1)
  a.x+=.84
  path.advance(a,STEP*2,1)
  expect(path.points).toHaveLength(2)
  expect(path.points[1].dx).toBe(1)
  a.x-=11
  path.advance(a,STEP*3,1)
  expect(path.points).toHaveLength(0)
  path.begin({type:'evade',actor:0,x:a.x,z:a.z},a,.2)
  a.hp=0
  path.advance(a,.2,1)
  expect(path.points).toHaveLength(0)
})

it('carries a fading trail across one delayed turn, no extra line or water from the jump',async()=>{
  const { GameSimulation }=await import('../core/GameSimulation')
  for(const when of [1,8,20,22]){
    const g=new GameSimulation(42)
    const a=g.actors[0],path=new StepPath()
    let kicked=false
    for(let k=0;k<38;k++){
      g.step({move:{x:Number(k<when),z:Number(k===when)},yaw:0,pitch:-.15,evade:k===0,jump:k===when,draw:false,release:false})
      for(const e of g.events) {
        if(e.actor)continue
        if(e.type==='evade')path.begin(e,a,g.time)
        if(e.type==='kick'){path.kick(e,a,g.time);kicked=true}
      }
      const spray=path.advance(a,g.time,1)
      if(a.y>0)expect(spray).toBeUndefined()
      if(kicked) {
        const last=path.points.at(-1)!
        expect(last.x).toBeCloseTo(a.x,8)
        expect(last.z).toBeCloseTo(a.z,8)
        expect(last.distance).toBeLessThanOrEqual(stepLength+1e-6)
        expect(Number.isFinite(last.speed)).toBe(true)
      }
    }
    expect(kicked).toBe(true)
    expect(path.points.length).toBeGreaterThan(9)
    expect(path.points[0].x).toBeCloseTo(69.75)
    expect(path.points.every(p=>p.x<=71.58+1e-8)).toBe(true)
  }
})
