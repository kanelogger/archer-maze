import { expect,it } from 'vitest'
import { STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { hasLineOfSight } from '../core/collision'
import { Reel } from '../core/Reel'
import { ReelCut,track } from '../scene/ReelCut'
import { orbit } from '../scene/PhotographicLens'
import { channels } from '../scene/Discharge'
import { lightning } from '../core/Weather'
import { forward } from '../core/math'

function take() {
  const g=new GameSimulation(42,false,'archer',[{name:'黎',role:'archer'},{name:'墨',role:'assassin'}])
  const reel=new Reel()
  const b=g.chimes.plates.find(p=>p.plaza===1&&Math.abs(p.yaw)>3)!
  const [p,q]=g.actors
  const yaw=b.yaw+Math.PI, pitch=-.107, f=forward(yaw)
  Object.assign(p,{x:b.x-7.1*f.x-.86*f.z,z:b.z-7.1*f.z+.86*f.x,yaw,pitch})
  Object.assign(q,{x:b.x-4*f.x-3.3*f.z,z:b.z-4*f.z+3.3*f.x})
  g.crystals.length=g.orbs.length=0
  for(let i=0;i<260;i++){
    const input={move:{x:0,z:0},yaw,pitch,draw:i>=50&&i<98,release:i===98}
    g.stepDuel([input])
    reel.record(g)
  }
  return {g,reel}
}

it('keeps the last fraction of an arrow all the way into the plate',()=>{
  const {g,reel}=take()
  const f=reel.lastFlight()!
  const impact=reel.get(f.last+1).events.find(e=>e.type==='chime')!
  expect(impact.flight?.id).toBe(f.id)
  const last=track(reel,g.maze,f,f.last)!
  const end=track(reel,g.maze,f,f.last+impact.arrival!)!
  const tail=track(reel,g.maze,f,f.last+4)!
  expect(last.moving).toBe(true)
  expect(end.moving).toBe(false)
  expect(tail.moving).toBe(false)
  expect(end.a.age-last.a.age).toBeCloseTo(STEP*impact.arrival!,8)
  expect(tail.a).toEqual(end.a)
})

it('cuts a scored sequence with one reversible clock for real time, stepping and fixed-rate prints',()=>{
  const {g,reel}=take()
  const cut=new ReelCut(reel,g.maze)
  expect(cut.event?.type).toBe('chime')
  expect(cut.first).toBeGreaterThan(reel.first)
  expect(cut.last).toBeLessThan(reel.last)
  expect(cut.duration).toBeGreaterThan(200)
  let last=-Infinity,arrowFrames=0
  for(let i=0;i<=Math.ceil(cut.duration);i++){
    const t=cut.source(i)
    expect(t).toBeGreaterThan(last)
    expect(cut.elapsed(t)).toBeCloseTo(Math.min(i,cut.duration),8)
    last=t
    const view=cut.camera(t,reel.get(Math.round(t)).actors[0])
    if(view.shaft)arrowFrames++
    const eye=orbit(g.maze,view.focus,view.lens)
    expect(hasLineOfSight(g.maze,view.focus,eye)).toBe(true)
    expect(eye.y).toBeGreaterThan(.17)
  }
  expect(arrowFrames).toBeGreaterThan(42)
  expect(last).toBe(cut.last)
})

it('includes the initial parry even when the reflected projectile has age zero',()=>{
  const {g,reel}=take()
  for(let i=0;i<8;i++){
    g.tick++
    g.arrows.length=g.events.length=0
    g.arrows.push({id:312,owner:0,x:5,y:1,z:5+i/2,returned:true,velocity:{x:0,y:0,z:30},damage:1,age:i*STEP})
    reel.record(g)
  }
  expect(reel.lastFlight()).toEqual({id:312,first:g.tick-7,last:g.tick})
})

it('provides a bounded and reversible edit even when there are no tagged moments',()=>{
  const g=new GameSimulation(22), film=new Reel()
  for(let i=0;i<22;i++){
    g.tick=i
    film.record(g)
    const cut=new ReelCut(film,g.maze)
    expect(cut.duration).toBeGreaterThanOrEqual(0)
    expect(cut.source(0)).toBe(cut.first)
    expect(cut.source(cut.duration)).toBe(cut.last)
    const p=cut.camera(0,g.actors[0])
    expect(Number.isFinite(p.lens.tilt)).toBe(true)
  }
})

it('keeps the actor in the story frame at the apex of a jump', () => {
  const game = new GameSimulation(3)
  const reel = new Reel()
  for (let n = 0; n < 55; n++) {
    game.step({ move: { x: 0, z: 0 }, yaw: 0, pitch: 0, draw: false, release: false, jump: n === 0 })
    reel.record(game)
  }
  const edit = new ReelCut(reel, game.maze)
  const p = reel.get(25).actors[0]
  const { focus, lens } = edit.camera(25, p)
  expect(p.y).toBeGreaterThan(2)
  expect(focus.y).toBeGreaterThan(p.y + .5 * p.height)
  expect(focus.y).toBeLessThan(p.y + p.height)
  expect(hasLineOfSight(game.maze, focus, orbit(game.maze, focus, lens))).toBe(true)
})

it('keeps all leaders attached to their own storm and within the shared index budget',()=>{
  const all=channels()
  expect(all.length*4).toBeLessThan(65536)
  for(let i=0;i<lightning.length;i++){
    const strokes=all.filter(s=>s.strike===i)
    const spine=strokes.filter(s=>s.branch===0)
    expect(spine).toHaveLength(256)
    for(let k=1;k<spine.length;k++)expect(spine[k].start).toBe(spine[k-1].end)
    const anchors=new Set(strokes.map(s=>s.end))
    expect(strokes.filter(a=>a.branch>0).every(a=>anchors.has(a.start))).toBe(true)
    expect(strokes.every(s=>s.energy>0 && s.energy<=1)).toBe(true)
    expect(strokes.some(s=>s.branch===1)).toBe(true)
  }
})
