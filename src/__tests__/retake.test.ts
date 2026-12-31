import { expect, it } from 'vitest'
import { GameSimulation } from '../core/GameSimulation'
import { cameraPose } from '../core/cameraPose'
import { Reel } from '../core/Reel'
import { retakePlan, sameMoment, segmentScore } from '../core/Retake'
import { commandFromKeys, InvalidReplay, ReplayRecorder } from '../core/soloReplay'
import type { Role } from '../core/types'
import { STEP } from '../config/balance'

it.each(['archer','assassin'] as Role[])('creates an independent %s at a selected tick and never extends beyond the recorded input', role=>{
  const seed=574
  const live=new GameSimulation(seed,false,role)
  const tape=new ReplayRecorder(), reel=new Reel()
  let arm=cameraPose(live.maze,live.actors[0],Infinity,0).distance
  reel.record(live)
  const liveArms=[arm]
  for(let tick=1;tick<=560;tick++){
    if (tick===350) {
      live.cancelDraw()
      tape.interrupt()
    }
    const a=live.actors[0]
    const input=a.hp?{
      f:Number(tick<151),r:-Number(tick>=220 && tick<258),yaw:1.52+.005*tick,pitch:-.126,
      pressed:tick===315||tick===392,held:tick>=315&&tick<350||tick>=392&&tick<429,
      release:tick===429,evade:tick===230,cancel:false,jump:tick===207,
    }:undefined
    tape.record(input)
    live.step(input&&commandFromKeys(input,p=>cameraPose(live.maze,p,arm,STEP)))
    arm=cameraPose(live.maze,a,arm,STEP).distance
    liveArms.push(arm)
    reel.record(live)
  }
  expect(()=>tape.branch(seed,role,561)).toThrow(InvalidReplay)
  expect(()=>tape.branch(seed,role,-1)).toThrow(InvalidReplay)
  const state=structuredClone(live.actors)
  for(const tick of [210,234,248,327,350,408,429,557]){
    const trial=tape.branch(seed,role,tick)
    while(trial.advance()){}
    expect(trial.advance()).toBe(false)
    expect(trial.game.tick).toBe(tick)
    expect(trial.arm).toBeCloseTo(liveArms[tick],10)
    expect(sameMoment(trial.game,reel.get(tick))).toBe(true)
    trial.game.actors[0].xp++
    expect(sameMoment(trial.game,reel.get(tick))).toBe(false)
    expect(live.actors).toEqual(state)
  }
  expect(()=>tape.encode()).toThrow('Incomplete match')
})

it('selects a playable interval on a scrubbed death, a pinned highlight or the tail of a clip',()=>{
  const g=new GameSimulation(23),reel=new Reel()
  expect(retakePlan(reel,0)).toBeUndefined()
  for(let t=0;t<=390;t++){
    g.tick=t
    g.actors[0].hp=t>=199&&t<318?0:4
    g.events.length=0
    if(t===135)g.events.push({type:'chime',actor:0,x:5,z:5,plaza:1})
    reel.record(g)
  }
  const dead=retakePlan(reel,237)!
  expect(dead.first).toBe(168)
  expect(dead.lead).toBeLessThan(dead.first)
  expect(retakePlan(reel,390)?.first).toBe(150)
  const best=retakePlan(reel.best!.reel,129)!
  expect(best.first).toBe(129)
  expect(best.last).toBeLessThan(reel.last)
  expect(best.lead%24).toBe(0)
  const original=g.actors[0]
  expect(segmentScore(original,{...original,hp:0,deaths:1,xp:7})).toEqual({xp:-3,deaths:1,kills:0,hp:0})
})
