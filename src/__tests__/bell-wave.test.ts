import { describe, expect, it } from 'vitest'
import { STEP } from '../config/balance'
import { waveDelay, waveDuration, waveFraction, waveHeight, waveRadius, pulseRadius } from '../core/BellWave'
import { cameraPose } from '../core/cameraPose'
import { GameSimulation } from '../core/GameSimulation'
import { commandFromKeys, MATCH_TICKS, ReplayRecorder, replaySolo, type SoloInput } from '../core/soloReplay'
import { Reel } from '../core/Reel'
import type { GameEvent } from '../core/types'
import { ArrowRemains } from '../scene/Arrowcraft'

const mid = waveDelay + waveDuration / 2
const origin = {x:0,z:0}
const axis = (x:number,y=0) => ({x,y,z:0})

describe('expanding bell wave', () => {
  it('finds the first intersection on both a rising wave and a fast traversing shot', () => {
    expect(pulseRadius(waveDelay-.01)).toBe(0)
    expect(pulseRadius(mid)).toBeCloseTo(waveRadius/2)
    expect(pulseRadius(waveDelay+waveDuration+.01)).toBe(0)
    const aperture = waveRadius*.5
    const end = mid+STEP/2
    // The front is exactly at the mid-point of each of these chords at half a tick.
    expect(waveFraction(origin,axis(aperture),axis(aperture),end)).toBeCloseTo(.5,9)
    expect(waveFraction(origin,axis(aperture-.3),axis(aperture+.3),end)).toBeCloseTo(.5,9)
    expect(waveFraction(origin,axis(aperture+.3),axis(aperture-.3),end)).toBeCloseTo(.5,9)
    expect(waveFraction(origin,axis(0,waveHeight/2),axis(0,waveHeight/2),end)).toBeCloseTo(.5,9)
    const u=waveFraction(origin,axis(-.35),axis(.35),waveDelay+STEP*2)
    expect(u).toBeGreaterThan(0)
    expect(u).toBeLessThan(.5)
    expect(.35-.7*u).toBeCloseTo(pulseRadius(waveDelay+STEP*(1+u)))
  })

  it('excludes the wake, adjoining lanes, overflight and both inactive ends of the tick', () => {
    expect(waveFraction(origin,axis(1),axis(1.13),mid)).toBe(Infinity)
    expect(waveFraction(origin,axis(6.2),axis(6.8),mid)).toBe(Infinity)
    expect(waveFraction(origin,axis(0,2.6),axis(.08,2.67),waveDelay+waveDuration)).toBe(Infinity)
    const a=axis(.02),b=axis(-.28)
    expect(waveFraction(origin,a,b,waveDelay)).toBe(Infinity)
    expect(waveFraction(origin,axis(6.3),axis(6.1),waveDelay+waveDuration+STEP)).toBe(Infinity)
    expect(waveFraction(origin,axis(1),axis(1),waveDelay+waveDuration+1)).toBe(Infinity)
  })

  it('respects an earlier physical obstacle, and catches an opponent in the open', () => {
    const g=new GameSimulation(574)
    const c=g.chimes.centres[0]
    g.chimes.hear({type:'chime',actor:4,plaza:0,...c},0)
    const from={...c,x:c.x+3.16,y:.2}
    const to={...c,x:c.x+2.48,y:.2}
    const tick=Math.round(mid/STEP)
    const hit=g.chimes.intercept(from,to,tick)
    expect(hit?.caller).toBe(4)
    expect(g.chimes.intercept(from,to,tick,from)).toBeUndefined()
    expect(g.chimes.intercept(from,to,tick,hit!.point)).toBeUndefined()
    expect(g.chimes.intercept(from,to,tick,to)).toEqual(hit)
    g.tick=tick-1
    g.arrows.push({...from,id:800,velocity:{x:(to.x-from.x)/STEP,y:0,z:0},damage:2,owner:3,age:.1})
    g.step()
    const split=g.events.find(e=>e.type==='shatter')
    expect(split).toMatchObject({actor:3, source:4, plaza:0,flight:{id:800}})
    expect(g.arrows.some(a=>a.id===800)).toBe(false)
    expect(g.events.some(e=>e.type==='hurt')).toBe(false)
    const remains=new ArrowRemains(g.maze,[])
    remains.shatter(split!,g.time)
    expect(remains.pieces.map(p=>[p.point,p.vane])).toEqual([[true,false],[false,true]])
    expect(remains.pieces.reduce((n,p)=>n+p.span,0)).toBeCloseTo(.95)
    const log=remains.capture()
    for(let i=0;i<90;i++)remains.step(g.time+(i+1)*STEP)
    expect(remains.pieces.every(p=>p.a.p.y>=.014&&p.b.p.y>=.014)).toBe(true)
    remains.resetFilm(log)
    expect(remains.pieces[0].a.p.x).toBeCloseTo(split!.x)
  })
})

// The same seed and physical inputs as the ego-lite stills in courtyard.mjs.
// No fixed positions, reserved gongs, damage edits or injected projectiles.
function play(jump:boolean,full=false){
  const game=new GameSimulation(574)
  const human=game.actors[0]
  const log=new ReplayRecorder()
  const reel=new Reel()
  const events: [number,GameEvent][]=[]
  const start=human.yaw
  let arm=cameraPose(game.maze,human,Infinity,0).distance
  const camera=(actor:typeof human)=>cameraPose(game.maze,actor,arm,STEP)
  for(let t=1;t<=(full?MATCH_TICKS:342);t++){
    const input: SoloInput={
      f:Number(t>=30&&t<64||t>=266&&t<269),r:-Number(t>=64&&t<102),
      yaw:start-.0027*(t>=195?27:t>=116?11:0), pitch:-.15-.0027*(t>=195?15:t>=116?-31:0),
      held:t>=116&&t<161||t>=195&&t<240, pressed:t===116||t===195,release:t===161||t===240,
      cancel:false,jump:jump&&t===217,evade:t===267,
    }
    const keys=human.hp?input:undefined
    log.record(keys)
    game.step(keys&&commandFromKeys(keys,camera))
    arm=cameraPose(game.maze,human,arm,STEP).distance
    if(t<=342) {
      reel.record(game)
      for(const e of game.events)if(!e.actor)events.push([t,e])
    }
  }
  return {game,log,reel,events}
}

it('replays an entire game with Q and a shattered shot, and leaves a jump-shot lane above the same pulse', () => {
  const {game,events,log,reel}=play(false,true)
  const above=play(true)
  const impact=events.find(([,e])=>e.type==='shatter')
  expect(impact).toMatchObject([244,{actor:0,source:0,plaza:0}])
  expect(impact![1].arrival).toBeGreaterThan(0)
  expect(impact![1].arrival).toBeLessThan(1)
  expect(reel.get(244).events.some(e=>e.flight?.id===impact![1].flight!.id)).toBe(true)
  expect(above.events.find(([,e])=>e.type==='impact')?.[0]).toBe(254)
  expect(above.events.some(([,e])=>e.type==='shatter')).toBe(false)
  for(const timeline of [events,above.events]){
    expect(timeline.find(([,e])=>e.type==='chime')?.[0]).toBe(174)
    expect(timeline.find(([,e])=>e.type==='evade')?.[0]).toBe(267)
  }
  const repeated=replaySolo(574,'archer',log.encode())
  expect(repeated.actors).toEqual(game.actors)
  expect(repeated.ledger).toEqual(game.ledger)
})

it('makes an intercepted shot individually selectable even four ticks after a release', async()=>{
  const {reel,game}=play(false)
  expect(reel.notes()).toContainEqual({label:'断箭',tick:244})
  const { ReelCut }=await import('../scene/ReelCut')
  const cut=new ReelCut(reel,game.maze,244)
  expect(cut.event?.type).toBe('shatter')
  expect(cut.camera(245,reel.get(245).actors[0]).lens.radius).toBeLessThan(2.2)
  expect(cut.camera(288,reel.get(288).actors[0]).lens.radius).toBeGreaterThan(4)
})
