import { expect,it } from 'vitest'
import { GameSimulation } from '../core/GameSimulation'
import { SIZE } from '../config/balance'
import { LightMeter,meterStops } from '../scene/LightMeter'
import { fieldSize } from '../core/StoneSurface'

it('meters only visible lamps, downweights edge highlights and limits compensation',()=>{
  const field=new Uint8Array(fieldSize*fieldSize*4).fill(85)
  const eye={x:11.25,z:11.25,y:1.96}
  const wall=new GameSimulation(1).maze
  wall.walls.fill(0)
  const view={x:0,y:0,z:1}
  const empty=()=>meterStops(wall,field,[],eye,view,1.13,1,0)
  const lit=(x:number,z:number)=>meterStops(wall,field,[{x,y:2.37,z}],eye,view,1.13,1,0)
  const dark=empty()
  const direct=lit(11.25,15.5)
  expect(direct).toBeLessThan(dark)
  expect(lit(15.5,15.5)).toBeGreaterThan(direct)
  expect(lit(11.25,9.3)).toBe(dark)
  wall.walls[SIZE*3+2]=1
  expect(lit(11.25,15.5)).toBe(empty())
  field.fill(0)
  expect(empty()).toBeLessThan(.3)
  field.fill(255)
  expect(empty()).toBeGreaterThan(-.28)
})

it('adapts in stops, changing exposure more slowly when the last lamp goes out',()=>{
  const a=new LightMeter(),b=new LightMeter()
  a.adapt(-.24,.25)
  b.adapt(.24,.25)
  expect(Math.abs(Math.log2(a.gain.x))).toBeGreaterThan(Math.log2(b.gain.x))
  const c=new LightMeter()
  for(let i=0;i<30;i++)c.adapt(.24,1/120)
  expect(b.gain.x).toBeCloseTo(c.gain.x,10)
  expect(c.gain.y**2.2).toBeCloseTo(c.gain.x,10)
  c.adapt(.1,.02,true)
  expect(c.gain.x).toBeCloseTo(2**.1,10)
})
