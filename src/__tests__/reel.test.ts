import { describe, expect, it } from 'vitest'
import { STEP } from '../config/balance'
import { Reel, capacity, secondsOnFilm } from '../core/Reel'
import { GameSimulation } from '../core/GameSimulation'
import { orbit, portrait } from '../scene/ReplayStage'
import { hasLineOfSight } from '../core/collision'
import { center } from '../core/maze'
import { DuelView } from '../lan/DuelView'

describe('local action reel',()=>{
  it('copies mutable poses, velocities, plates and transient payloads, with bounded lead-in',()=>{
    const g=new GameSimulation(42)
    const view = new Reel()
    g.arrows.push({id:13,x:30,y:1,z:48,owner:0,age:STEP,damage:2,velocity:{x:1,y:2,z:30}})
    g.events.push({type:'hurt',actor:2,source:0,x:30,z:48,hit:{x:30,y:.92,z:48},incoming:g.arrows[0].velocity})
    const firstActor={...g.actors[0]},gem={...g.crystals[0]}
    view.record(g)
    g.actors[0].yaw+=.2
    g.crystals[0].age=23
    g.arrows[0].velocity.y=-1
    g.events[0].hit!.y=2
    g.chimes.last[0]=1
    expect(view.get(0).arrows[0].velocity.y).toBe(2)
    expect(view.get(0).events[0].hit!.y).toBe(.92)
    expect(view.get(0).bells[0]).toBeLessThan(0)
    expect(view.get(0).actors[0]).toEqual(firstActor)
    expect(view.get(0).crystals[0]).toEqual(gem)
    for(let j=0;j<capacity*3;j++){
      g.step()
      view.record(g)
    }
    expect(view.last-view.first).toBe(secondsOnFilm/STEP)
    expect(view.last-view.leadIn(view.first)).toBe(capacity-1)
    expect(()=>view.get(0)).toThrow()
    for(let i=view.leadIn(view.first);i<=view.last;i++) expect(view.get(i).tick).toBe(i)
    const copy=structuredClone(view.get(view.last))
    g.actors[0].hp=0
    expect(view.get(view.last)).toEqual(copy)
  })

  it('selects only own arrows and marks releases, stuns and sounds exactly once',()=>{
    const g=new GameSimulation(91), film=new Reel()
    for(let i=0;i<100;i++) {
      g.tick=i
      g.events.length=0
      g.arrows.length=0
      if(i===31)g.events.push({type:'shot',x:0,z:0,actor:0})
      if(i>=31&&i<44)g.arrows.push({id:33,owner:0,x:0,y:1,z:i,age:(i-30)*STEP,damage:1,velocity:{x:0,y:0,z:30}})
      if(i===44)g.events.push({type:'chime',x:0,z:0,actor:0,plaza:2})
      if(i===89)g.events.push({type:'hurt',x:0,z:0,actor:4,source:0,armorBroken:true})
      g.arrows.push({id:22,owner:2,x:1,y:1,z:i,age:i*STEP,damage:1,velocity:{x:0,y:0,z:40}})
      film.record(g)
      film.record(g)
    }
    expect(film.lastFlight()).toEqual({first:31,last:43,id:33})
    expect(film.notes().map(m=>m.label)).toEqual(['放箭','鸣钟','破甲'])
  })

  it('can be inspected without changing either the RNG or the subsequent score',()=>{
    const g=new GameSimulation(777,true), h=new GameSimulation(777,true), tape=new Reel()
    for (let i=0;i<1200;i++){
      g.step();h.step()
      tape.record(g)
      if(i%10===0){ tape.notes();tape.lastFlight() }
    }
    expect(g.actors).toEqual(h.actors)
    expect(g.crystals).toEqual(h.crystals)
    expect(g.arrows).toEqual(h.arrows)
    expect(g.ledger).toEqual(h.ledger)
  })

  it('keeps an orbit inside open lanes at multiple zooms, heights and turns',()=>{
    const g=new GameSimulation(42)
    const hero=g.actors[0]
    for(const tile of g.maze.open.filter((_,i)=>i%5===0)){
      const focus={...center(tile),y:hero.height*.56}
      const lens=portrait(g.maze,hero)
      for(let i=0;i<72;i++){
        lens.yaw=i*.08726646
        lens.tilt=Math.sin(i/8)
        lens.radius=1+i%8
        const eye=orbit(g.maze,focus,lens)
        if(eye.y<.18||eye.y>3.45||!hasLineOfSight(g.maze,focus,eye))throw Error('photographer entered masonry')
      }
    }
  })

  it('keeps the same environmental origin across swapped LAN seat assignments',()=>{
    const g=new GameSimulation(852,false,'archer',[{name:'主',role:'archer'},{name:'客',role:'assassin'}])
    const initial={tick:0,actors:g.actors,arrows:g.arrows,crystals:g.crystals,orbs:g.orbs,events:[]}
    const guest=new DuelView(852,1,structuredClone(initial))
    expect(guest.entrance).toEqual(g.entrance)
    expect(guest.actors[0].yaw).not.toBe(g.actors[0].yaw)
    expect(guest.chimes.plates).toEqual(g.chimes.plates)
  })
})

it('pins a scored highlight without copying or corrupting the running six seconds',()=>{
  const g=new GameSimulation(42)
  const log=new Reel()
  function advance(t:number){
    while(g.tick<t) {
      g.tick++
      g.events.length=0
      g.actors[0].x=g.tick/1000
      if(g.tick===288)g.events.push({type:'chime',plaza:1,x:14,z:12,actor:0})
      if(g.tick===1143)g.events.push({type:'kill',x:15,z:12,actor:1,source:0,returned:true})
      log.record(g)
    }
  }
  advance(400)
  expect(log.best?.mark.tick).toBe(288)
  expect(log.best?.reel.get(288)).toBe(log.get(288))
  advance(1120)
  expect(log.best?.reel.get(288).actors[0].x).toBe(.288)
  expect(log.best?.reel.get(288).events[0].type).toBe('chime')
  expect(()=>log.get(288)).toThrow()
  advance(2200)
  expect(log.best?.mark).toMatchObject({label:'弹反绝杀',tick:1143})
  expect(log.best?.reel.get(1143).actors[0].x).toBe(1.143)
  expect(log.get(log.last).actors[0].x).toBe(2.2)
})

it.each([true,false])('opens the preset past a nearby drawn bow without moving the shooter, portrait=%s',front=>{
  const game=new GameSimulation(42),{maze}=game
  const p={...game.actors[0],...center(maze.plazas[0]),yaw:0}
  const focus={...p,y:p.height*.58+(front?.31:0)}
  const baseline=portrait(maze,p,front)
  const eye=orbit(maze,focus,baseline)
  // The torso clears the old centre ray but the bow hand reaches into it.
  const a={...game.actors[2],charging:true,yaw:baseline.yaw-Math.PI/2,
    x:p.x+.55*(eye.x-p.x)+.84*Math.cos(baseline.yaw),
    z:p.z+.55*(eye.z-p.z)-.84*Math.sin(baseline.yaw)}
  const grip={x:a.x+.84*Math.sin(a.yaw),z:a.z+.84*Math.cos(a.yaw)}
  const offset=(yaw:number)=>
    Math.abs((grip.x-p.x)*Math.cos(yaw)-(grip.z-p.z)*Math.sin(yaw))
  const cast=Object.freeze([Object.freeze(p),Object.freeze(a)])
  const preset=portrait(maze,p,front,cast)
  expect(offset(baseline.yaw)).toBeLessThan(.01)
  expect(offset(preset.yaw)).toBeGreaterThan(.7)
  const clear=orbit(maze,focus,preset)
  expect(hasLineOfSight(maze,focus,clear)).toBe(true)
  expect(Math.hypot(clear.x-p.x,clear.z-p.z)).toBeGreaterThan(2)
  expect(preset).toMatchObject({shot:baseline.shot,focal:baseline.focal,radius:baseline.radius})
  expect(portrait(maze,p,front,[a,p])).toEqual(preset)
  expect(portrait(maze,p,front,[p,{...a,hp:0}])).toEqual(baseline)
  expect(portrait(maze,p,front,[p,{...a,x:p.x+20}])).toEqual(baseline)
})
