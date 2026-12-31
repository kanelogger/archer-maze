import {expect,it} from 'vitest'
import {ARROW_RADIUS} from '../config/balance'
import {GameSimulation} from '../core/GameSimulation'
import type {GameEvent, Vec3} from '../core/types'
import {moonDirection} from '../scene/Sky'
import {lightField,relight} from '../scene/CourtyardLight'
import {afterglow,hitsChimney,lampMount,lanternSite,Lanterns,type LampSite} from '../scene/Lanterns'

function arrow(lamp:LampSite,offset=0,dy=0,charged=true):GameEvent {
  const {normal:n,site}=lamp
  const gap=ARROW_RADIUS-lampMount.glassDepth
  const point={x:site.x+n.x*gap+n.z*offset,z:site.z+n.z*gap-n.x*offset,y:site.y+dy}
  const incoming={x:-45*n.x,z:-45*n.z,y:1.4}
  return {...point,type:'impact',actor:0,incoming,
    flight:{...point,damage:2,charged,age:.3,id:1,owner:0,velocity:incoming}}
}

it.each([0,1,2,3])('requires a real charged contact inside the chimney on face %i',side=>{
  const p=lanternSite(0,{x:8,y:2.4,z:8},side)
  expect(hitsChimney(p,arrow(p))).toBe(true)
  expect(hitsChimney(p,arrow(p,.056,.14))).toBe(true)
  expect(hitsChimney(p,arrow(p,.081))).toBe(false)
  expect(hitsChimney(p,arrow(p,0,.177))).toBe(false)
  expect(hitsChimney(p,arrow(p,0,0,false))).toBe(false)
  expect(hitsChimney(p,{...arrow(p),type:'shatter'})).toBe(false)
  expect(hitsChimney(p,{...arrow(p),plaza:1})).toBe(false)
  expect(hitsChimney(p,{...arrow(p),incoming:p.normal})).toBe(false)
})

it('can seek before the break and branch to a different lamp with the very same remaining count',()=>{
  const lit:Vec3[]=[{x:12,y:2.4,z:24},{x:27,y:2.45,z:12}]
  const field=new Lanterns(lit)
  const snapshot=lit.slice()
  const before=field.fallen
  field.register(lit[0],0)
  field.register(lit[1],3)
  const [a,b]=field.sites
  const strike=arrow(a)
  expect(field.strike(strike,7)?.id).toBe(0)
  const at=field.fallen
  expect(field.strike(strike,7.05)).toBeUndefined()
  expect(lit).toEqual(snapshot.slice(1))
  expect(before).toHaveLength(0)
  field.resetFilm(before)
  expect(lit).toEqual(snapshot)
  expect(field.strike(arrow(b),9)?.id).toBe(1)
  const version=field.revision
  field.resetFilm(at)
  expect(field.revision).toBeGreaterThan(version)
  expect(lit).toEqual(snapshot.slice(1))
  expect(field.litAt(0)).toBe(false)
  expect(field.litAt(1)).toBe(true)
  expect(afterglow(0)).toBe(1)
  expect(afterglow(.2)).toBeLessThan(.5)
  expect(afterglow(1.4)).toBe(0)
  field.resetFilm()
  expect(lit).toEqual(snapshot)
})

it('recomputes only the warm bounce and reproduces the full light-field solution',()=>{
  const {maze,entrance}=new GameSimulation(42)
  const a={...entrance,y:2.3}, b={...a,z:a.z+7}
  const moon=moonDirection(entrance.yaw)
  const field=lightField(maze,[a,b],moon)
  const before=field.slice()
  relight(field,maze,[b])
  const expected=lightField(maze,[b],moon)
  expect(field.every((v,i)=>expected[i]===v)).toBe(true)
  expect(field.some((v,i)=>i%4===2&&v<before[i])).toBe(true)
  expect(field.every((v,i)=>i%4===2||v===before[i])).toBe(true)
  relight(field,maze,[])
  expect(field.every((v,i)=>i%4!==2||!v)).toBe(true)
  relight(field,maze,[a,b])
  expect(field.every((v,i)=>v===before[i])).toBe(true)
})

it('ties the highlight to real inputs, preserves the fire before the strike and never changes the simulation event',async()=>{
  const {cameraPose}=await import('../core/cameraPose')
  const {commandFromKeys}=await import('../core/soloReplay')
  const {Reel}=await import('../core/Reel')
  const {ReelCut}=await import('../scene/ReelCut')
  const {STEP}=await import('../config/balance')
  const field=new Lanterns([])
  // Physical glass centre from the 74th layout at the end of the lane.
  field.register({x:52.36458999626338,y:2.485934517653659,z:49.5+lampMount.emitterDepth},0)
  const game=new GameSimulation(74), actor=game.actors[0],yaw=actor.yaw
  let arm=cameraPose(game.maze,actor,Infinity,0).distance
  const log=new Reel()
  for(let t=1;t<289;t++){
    game.step(commandFromKeys({
      yaw:yaw-(t>=35?619:0)*.0027,pitch:-.15+(t>=35?39:0)*.0027,
      f:0,r:0,jump:t===82,evade:false,pressed:t===36,held:t>=36&&t<90,
      release:t===90,cancel:false,
    },p=>cameraPose(game.maze,p,arm,STEP)))
    arm=cameraPose(game.maze,actor,arm,STEP).distance
    log.record(game,e=>!!field.query(e))
    for(const event of game.events) {
      expect(Object.hasOwn(event,'extinguished')).toBe(false)
      field.strike(event,t*STEP)
    }
  }
  expect(field.fallen).toHaveLength(1)
  expect(log.notes()).toContainEqual({tick:103,label:'熄灯'})
  expect(log.best?.mark).toMatchObject({tick:103,label:'一箭熄灯'})
  const cut=new ReelCut(log,game.maze,103)
  expect(cut.event?.extinguished).toBe(true)
  const before=cut.camera(102,log.get(102).actors[0])
  const after=cut.camera(154,log.get(154).actors[0])
  expect(before.focus.y-after.focus.y).toBeGreaterThan(1)
  expect(before.lens.radius).toBeLessThan(after.lens.radius)
  expect(log.get(103).events.find(e=>e.extinguished)).toMatchObject({type:'impact',flight:{id:73}})
})

it('hides and restores only the struck cylinder, its glow and its wall light code',()=>{
  const lit=[{x:18,y:2.43,z:15},{x:20,y:2.51,z:16}]
  const lanterns=new Lanterns(lit)
  lanterns.register(lit[0],0)
  lanterns.register(lit[1],5)
  const matrices=Float32Array.from({length:32},(_,i)=>i+1)
  const fixtures=Float32Array.from([25,20,17,4,33,506,212,11])
  const changed:string[]=[]
  const mesh={thinInstanceCount:2,thinInstanceBufferUpdated:(name:string)=>changed.push(name)} as unknown as import('@babylonjs/core/Meshes/mesh').Mesh
  lanterns.bind(mesh,fixtures,{mesh,matrices})
  const first=matrices.slice()
  lanterns.strike(arrow(lanterns.sites[1]),1)
  expect(fixtures[5]).toBe(0)
  expect(fixtures[0]).toBe(25)
  expect(matrices.slice(0,16)).toEqual(first.slice(0,16))
  expect(matrices.slice(16,28).every(v=>v===0)).toBe(true)
  expect(matrices.slice(28)).toEqual(first.slice(28))
  lanterns.resetFilm()
  expect(matrices).toEqual(first)
  expect(fixtures[5]).toBe(506)
  expect(changed).toEqual(['matrix','fixtures','matrix','fixtures'])
})
