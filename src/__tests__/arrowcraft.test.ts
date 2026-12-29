import { expect, it } from 'vitest'
import { ARROW_RADIUS, STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { visibleFaces } from '../core/Courtyard'
import { forward } from '../core/math'
import { cell } from '../core/maze'
import { ArrowRemains, shaftBend, strikeMaterial } from '../scene/Arrowcraft'
import { flightAt } from '../scene/Ravens'

it('lateral release flex has two unmoved nodes and rapidly damps',()=>{
  const u=Math.acos(.16)/2/Math.PI
  for (let i=0;i<100;i++){
    expect(Math.abs(shaftBend(u,i*STEP,42))).toBeLessThan(.000001)
    expect(Math.abs(shaftBend(1-u,i*STEP,42))).toBeLessThan(.000001)
  }
  expect(Math.abs(shaftBend(.5,.01,48))).toBeGreaterThan(.012)
  expect(Math.abs(shaftBend(.5,.6,48))).toBeLessThan(.0001)
})

it('distinguishes oak, lintel, worn stone and paving, retaining the embedded shaft',()=>{
  const g=new GameSimulation(42)
  const door=visibleFaces(g.maze)[0], facing=forward(door.yaw)
  const pile=new ArrowRemains(g.maze,[door])
  const p=door.point(.12,1.45,ARROW_RADIUS)
  expect(strikeMaterial([door],p)).toBe('oak')
  expect(strikeMaterial([door],door.point(.87,2.89,ARROW_RADIUS))).toBe('stone')
  expect(strikeMaterial([door],door.point(0,0,ARROW_RADIUS))).toBe('paving')
  const hit={...p,type:'impact' as const,actor:0,incoming:{x:-41*facing.x,y:.08,z:-41*facing.z}}
  expect(pile.strike(hit,{...facing,y:0},0)).toBe('oak')
  const position=pile.pieces[0].a.p.clone()
  pile.step(.04)
  pile.step(36)
  expect(pile.pieces[0].stuck).toBe(true)
  expect(pile.pieces[0].a.p).toEqual(position)
  pile.step(44)
  expect(pile.pieces.length).toBe(0)
})

it('breaks on hard stone, rebounds, sleeps, gets kicked and retires old fragments',()=>{
  const g=new GameSimulation(42), f=visibleFaces(g.maze)[0], facing=forward(f.yaw)
  const pile=new ArrowRemains(g.maze,[])
  const hit={...f.point(0,1.2,ARROW_RADIUS),type:'impact' as const,actor:0,incoming:{x:-41*facing.x,y:.18,z:-41*facing.z}}
  const strike=()=>pile.strike(hit,{...facing,y:0},0)
  expect(strike()).toBe('stone')
  expect(pile.pieces).toHaveLength(2)
  const landings:number[]=[]
  for(let i=1;i<=140;i++){
    pile.step(i*STEP,(_,energy)=>landings.push(energy))
    for(const piece of pile.pieces){
      for(const end of [piece.a,piece.b]){
        if(end.p.y<.014 || g.maze.walls[cell(end.p)])throw Error('Debris in solid stone')
      }
    }
  }
  expect(landings.length).toBeGreaterThanOrEqual(2)
  expect(pile.pieces.every(p=>p.asleep)).toBe(true)
  const fragment=pile.pieces[0]
  pile.kick({...g.actors[0],vx:7.2},fragment.a.p,3)
  expect(fragment.asleep).toBe(false)
  for(let i=0;i<64;i++)strike()
  expect(pile.pieces).toHaveLength(64)
  pile.resetFilm()
  expect(pile.pieces.length).toBe(0)
})

it('banks the flock into the valley, independently of frame rate',()=>{
  const bird={born:1,start:{x:10,y:4.7,z:12},angle:1.26,speed:7,lift:3.24,bend:.8,phase:3.2,size:.93}
  const a=flightAt(bird,1),b=flightAt(bird,1.72),c=flightAt(bird,4)
  expect(a.size).toBe(0)
  expect(b.size).toBeGreaterThan(.88)
  expect(b.y).toBeGreaterThan(a.y)
  expect(c.y).toBeGreaterThan(b.y)
  expect(c.effort).toBeLessThan(b.effort)
  expect(flightAt(bird,1.72)).toEqual(b)
})

it('uses the baked oak leaf and iron strap at different heights of the same mesh',()=>{
  const g=new GameSimulation(42)
  const gate={...visibleFaces(g.maze)[0],detailed:true}
  expect(strikeMaterial([gate],gate.point(.54,1.47,ARROW_RADIUS))).toBe('oak')
  expect(strikeMaterial([gate],gate.point(.54,1.30,ARROW_RADIUS))).toBe('iron')
  expect(strikeMaterial([gate],gate.point(1.4,1.3,ARROW_RADIUS))).toBe('stone')
})

it('a glancing blow can score a board, but cannot bury a shaft or dislodge one far away',()=>{
  const g=new GameSimulation(42)
  const gate=visibleFaces(g.maze)[0], n=forward(gate.yaw)
  const pile=new ArrowRemains(g.maze,[gate])
  const hit=(across:number,perpendicular:number,lateral:number,t:number)=>{
    const loc=gate.point(across,1.44,ARROW_RADIUS)
    return pile.strike({...loc,type:'impact',actor:0,incoming:{
      x:-perpendicular*n.x+lateral*n.z, y:0, z:-perpendicular*n.z-lateral*n.x,
    }},{...n,y:0},t)
  }
  expect(hit(.45,44,0,.2)).toBe('oak')
  expect(hit(-.31,10,39,.8)).toBe('oak')
  expect(pile.pieces.map(p=>p.stuck)).toEqual([true,false])
  expect(pile.scars[1].shear).toBeGreaterThan(.9)
  expect(hit(.47,37,.4,1.2)).toBe('oak')
  expect(pile.pieces.map(p=>p.stuck)).toEqual([false,false,true])
  const first=pile.pieces[0],stay=pile.pieces[2].a.p.clone()
  let sounds=0
  for(let t=0;t<125;t++)pile.step(1.2+t*STEP,()=>sounds++)
  expect(sounds).toBeGreaterThan(0)
  expect(first.asleep).toBe(true)
  expect(pile.pieces[2].a.p).toEqual(stay)
  expect(pile.scars).toHaveLength(3)
  expect(pile.scars[0].site.y).toBe(1.44)
  for(let i=0;i<110;i++)hit(.6,16,0,2+i*.3)
  expect(pile.scars).toHaveLength(96)
  pile.resetFilm()
  expect(pile.scars).toHaveLength(0)
})

it('keeps a spent arrow after hitting a bronze plate rather than embedding it in masonry',()=>{
  const g=new GameSimulation(42)
  const gong=g.chimes.plates[0], n=forward(gong.yaw)
  const pile=new ArrowRemains(g.maze,[])
  const v={x:-48*n.x,y:-1.2,z:-48*n.z}
  expect(pile.strike({...gong,hit:gong,actor:0,type:'chime',incoming:v},{...n,y:0},1)).toBe('iron')
  expect(pile.pieces.length).toBe(2)
  expect(pile.scars.length).toBe(0)
  expect(pile.pieces.every(piece=>!piece.stuck)).toBe(true)
})

it('seeking keeps the original broken shaft poses isolated from both the game and preceding takes',()=>{
  const g=new GameSimulation(42),door=visibleFaces(g.maze)[0],n=forward(door.yaw)
  const live=new ArrowRemains(g.maze,[])
  live.strike({...door.point(0,1.5,ARROW_RADIUS),type:'impact',actor:0,incoming:{x:-44*n.x,y:-.2,z:-44*n.z}},{...n,y:0},0)
  for(let i=1;i<9;i++)live.step(i*STEP)
  const photo=live.capture()
  const saved=photo.pieces[0].b.p.clone()
  const replay=new ArrowRemains(g.maze,[])
  replay.resetFilm(photo)
  for(let i=9;i<47;i++){
    live.step(i*STEP)
    replay.step(i*STEP)
  }
  expect(replay.pieces).toEqual(live.pieces)
  expect(photo.pieces[0].b.p).toEqual(saved)
  replay.resetFilm(photo)
  expect(replay.pieces[0].b.p).toEqual(saved)
  expect(live.pieces[0].b.p).not.toEqual(saved)
})
