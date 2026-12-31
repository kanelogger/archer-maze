import { describe, expect, it } from 'vitest'
import { ARROW_RADIUS, STEP } from '../config/balance'
import { cameraPose } from '../core/cameraPose'
import { gongDepth } from '../core/Courtyard'
import { GameSimulation } from '../core/GameSimulation'
import { commandFromKeys } from '../core/soloReplay'
import { weatherAt, windAt } from '../core/Weather'
import { cols, rows, Standard } from '../scene/Standard'
import { traceSlit } from '../scene/Banners'

function advance(flag:Standard,tick:number){
  const w=windAt(tick*STEP)
  flag.integrate(tick*STEP,w.x,w.z,weatherAt(tick*STEP).rain)
}

describe('hanging standards',()=>{
  it('holds the top rail in wind and rain, resists stretch and does not cross into masonry',()=>{
    const plate=new GameSimulation(574).chimes.plates[8],flag=new Standard(plate)
    const edge=(rows-1)*3*cols
    const pinned=flag.p.slice(edge)
    let depth=Infinity,stretch=0,flutter=0
    for(let i=0;i<630;i++){
      if(i===100)flag.toll({...plate,type:'chime',actor:0})
      advance(flag,8700+i)
      const p=flag.p
      for(let j=0;j<edge;j+=3){
        const k=j+3*cols
        stretch=Math.max(stretch,Math.hypot(p[k]-p[j],p[k+1]-p[j+1],p[k+2]-p[j+2]))
        depth=Math.min(depth,p[j+2])
        flutter=Math.max(flutter,Math.abs(p[j+2]-.078))
      }
    }
    expect(depth).toBeGreaterThan(.039)
    expect(stretch).toBeLessThan(1.84/7*1.085)
    expect(flutter).toBeGreaterThan(.067)
    expect(flag.p.slice(edge)).toEqual(pinned)
    expect(flag.tears).toHaveLength(0)
  })

  it('round-trips signed submillimetre deltas through neighbouring grid slots',()=>{
    const flag=new Standard(new GameSimulation(1).chimes.plates[0])
    const rest=flag.p.slice()
    for(let i=0;i<55;i++)advance(flag,i)
    const data=new Uint8Array(cols*rows*8*12)
    flag.pack(data,3,.7)
    let max=0
    for(let j=0;j<flag.p.length;j++){
      const row=Math.floor(j/(cols*3))
      const offset=4*((3*rows+row)*2*cols+Math.floor(j/3)%cols)+j%3
      const n=data[offset]/256+data[offset+cols*4]/65536-.5
      max=Math.max(max,Math.abs(n+rest[j]-.3*flag.prev[j]-.7*flag.p[j]))
    }
    expect(max).toBeLessThan(1/65536)
    expect(data.slice(0,3*cols*rows*8).some(Boolean)).toBe(false)
    expect(data.slice(4*cols*rows*8).some(Boolean)).toBe(false)
  })

  it('replays a puncture once, keeps the hole on the same patch and rejects back-face or grazing contacts',()=>{
    const plate={x:0,y:1.13,z:gongDepth,yaw:0,plaza:2}, flag=new Standard(plate)
    const shot={x:0,y:2.63,z:ARROW_RADIUS,actor:0,type:'impact' as const,incoming:{x:0,y:0,z:-48},arrival:.31}
    const before=flag.capture()
    expect(flag.pierce({...shot,incoming:{...shot.incoming,z:24}},2)).toBeUndefined()
    expect(flag.pierce({...shot,incoming:{...shot.incoming,z:-3}},2)).toBeUndefined()
    expect(flag.pierce({...shot,x:1.45},2)).toBeUndefined()
    expect(flag.pierce({...shot,plaza:2},2)).toBeUndefined()
    expect(flag.pierce(shot,2)).toBeDefined()
    expect(flag.pierce(shot,2)).toBeUndefined()
    const after=flag.capture()
    expect(after.tears[0].born).toBeCloseTo(2-.69*STEP)
    for(let i=120;i<227;i++)advance(flag,i)
    const torn=flag.capture()
    flag.reset(before)
    expect(flag.tears).toHaveLength(0)
    flag.reset(after)
    for(let i=120;i<227;i++)advance(flag,i)
    expect(flag.capture()).toEqual(torn)
    const tex=new Uint8Array(128*256*12)
    traceSlit(tex,7,flag.tears[0])
    let count=0
    for(let i=0;i<tex.length;i++)if(tex[i]>134) {
      count++
      if(i%512<384||Math.floor(i/512/256)!==1)throw Error('cut bled into another standard')
    }
    expect(count).toBeGreaterThan(38)
  })

  it.each([false,true])('accepts real archer and airborne blade inputs without editing the event, melee=%s',melee=>{
    const game=new GameSimulation(574,false,melee?'assassin':'archer'),actor=game.actors[0]
    const flag=new Standard(game.chimes.plates[10])
    const yaw=actor.yaw
    let arm=cameraPose(game.maze,actor,Infinity,0).distance,hit=0
    for(let t=1;t<226;t++){
      const forward=melee?26:34,strafe=melee?29:38
      game.step(commandFromKeys({
        yaw:yaw-(!melee&&t>=116?11:0)*.0027,pitch:-.15+(!melee&&t>=116?79:0)*.0027,
        f:t>=30&&t<30+forward||melee&&t>=123&&t<190?1:0,
        r:t>=30+forward&&t<30+forward+strafe?-1:0,
        jump:melee&&t===179,evade:false,pressed:t===(melee?189:116),held:!melee&&t>=116&&t<161,
        release:t===(melee?190:161),cancel:false,
      },p=>cameraPose(game.maze,p,arm,STEP)))
      arm=cameraPose(game.maze,actor,arm,STEP).distance
      for(const e of game.events)if(!e.actor){
        const original=JSON.stringify(e)
        if(melee?flag.slice(e,actor,game.time):flag.pierce(e,game.time))hit=t
        expect(JSON.stringify(e)).toBe(original)
      }
      advance(flag,t)
    }
    expect(hit).toBe(melee?189:175)
    expect(flag.tears).toHaveLength(1)
    expect(flag.tears[0].u).toBeCloseTo(.53,1)
    expect(flag.tears[0].v).toBeCloseTo(.62,1)
    expect(flag.tears[0].born).toBeCloseTo(melee?3.218:2.900,2)
  })
})
