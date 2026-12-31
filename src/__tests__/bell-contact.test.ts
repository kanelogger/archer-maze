import { expect, it } from 'vitest'
import { STEP } from '../config/balance'
import { pulseRadius, waveDelay, waveDuration, waveHeight, waveRadius } from '../core/BellWave'
import { GameSimulation } from '../core/GameSimulation'
import type { GameEvent } from '../core/types'
import { DuelView } from '../lan/DuelView'
import type { Snapshot } from '../lan/protocol'
import { fractureSite } from '../scene/BellCrest'

function salvo() {
  const game=new GameSimulation(574)
  const p=game.chimes.centres[0]
  const event:GameEvent={type:'chime',plaza:0,actor:1,...p}
  game.chimes.hear(event,0)
  const t=Math.round((waveDelay+.52*waveDuration)/STEP)
  const r=pulseRadius((t-.5)*STEP)
  for(let i=0;i<4;i++){
    const a=Math.PI*.5*i
    const dx=Math.sin(a),dz=Math.cos(a)
    const y=.2+i*.12
    const d=Math.sqrt(r*r-(y*waveRadius/waveHeight)**2)+.33
    game.arrows.push({
      id:870+i,x:p.x+dx*d,z:p.z+dz*d,y,
      velocity:{x:-dx*39.6,z:-dz*39.6,y:0},
      owner:i,age:.1,damage:1,
    })
  }
  game.tick=t-1
  game.step()
  return {game,p,event,t,split:game.events.filter(e=>e.type==='shatter')}
}

it('preserves all simultaneous incoming arrows on separate meridians, with no phantom body hits', () => {
  const {game,p,split,t}=salvo()
  expect(split.map(e=>e.flight!.id)).toEqual([870,871,872,873])
  expect(game.events.some(e=>e.type==='hurt')).toBe(false)
  for(const hit of split) {
    const time=(t-1+hit.arrival!)*STEP
    const rho=pulseRadius(time)/waveRadius
    const site=fractureSite(p,hit,time)!
    expect(site.born).toBe(time)
    expect((site.x-p.x)*rho+p.x).toBeCloseTo(hit.x,7)
    expect((site.z-p.z)*rho+p.z).toBeCloseTo(hit.z,7)
    expect(site.y*rho).toBeCloseTo(hit.y!,7)
    expect(game.arrows.some(a=>a.id===hit.flight!.id)).toBe(false)
  }
  expect(fractureSite(p,{...split[0],...p,y:0},0)).toBeUndefined()
  expect(fractureSite(p,{...split[0],y:waveHeight+1},0)).toBeUndefined()
})

it('maps a remote caller and every shattered flight to the correct LAN seats across a snapshot', () => {
  const {game,split,event,t}=salvo()
  const snap:Snapshot={tick:0,arrows:[],actors:game.actors,crystals:[],orbs:[],events:[]}
  const steps=[{tick:2,events:[event]},{tick:t+2,events:split}]
  const packet=JSON.parse(JSON.stringify({...snap,tick:t+2,events:steps}))
  for(const seat of [0,1,2,3]) {
    const view=new DuelView(574,seat,snap)
    const seen:GameEvent[]=[]
    view.receive(packet,()=>seen.push(...view.events))
    view.receive(packet,()=>seen.push(...view.events))
    const local=(id:number)=>id===seat?0:id===0?seat:id
    expect(view.chimes.last[0]).toBe(2)
    expect(view.chimes.callers[0]).toBe(local(1))
    expect(seen.map(e=>e.actor)).toEqual([1,0,1,2,3].map(local))
    for(const hit of seen.slice(1)) {
      expect(hit.source).toBe(local(1))
      expect(hit.flight!.owner).toBe(hit.actor)
      expect(hit.arrival).toBeGreaterThan(0)
      expect(hit.arrival).toBeLessThan(1)
    }
  }
})
