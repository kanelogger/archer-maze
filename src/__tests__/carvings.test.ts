import { expect,it } from 'vitest'
import { ARROW_RADIUS, WALL_HEIGHT } from '../config/balance'
import { visibleFaces } from '../core/Courtyard'
import { GameSimulation } from '../core/GameSimulation'
import { carvingContact, carvingSites } from '../scene/Carvings'
import { catchment,outflow,settleStream } from '../scene/Fountains'
import { keepsVista } from '../scene/Stonework'

it('anchors the water source to actual masonry and follows the falling jet into the lane',()=>{
  const game=new GameSimulation(574)
  const faces=visibleFaces(game.maze)
  const layout=carvingSites(game.maze,{lamps:[],spawn:game.entrance},574,new Map([[faces[0],.16]]),faces.slice(-35))
  const [outlet]=catchment(layout)
  expect(outlet).toBeDefined()
  const placement=layout.filter(s=>s.kind==='watcher')
  expect(placement.length).toBeGreaterThan(0)
  expect(new Set(placement.map(s=>s.face.wall)).size).toBe(placement.length)
  for(const p of placement)expect(keepsVista(game.entrance,p.position,1.29,WALL_HEIGHT+3.33)).toBe(true)
  const {span,mouth,pool}=outlet
  expect(mouth.y-.21*span-4.9*span*span).toBeCloseTo(0,6)
  const reach=()=>Math.hypot(pool.x-mouth.x,pool.z-mouth.z)
  settleStream(outlet,outflow(80))
  const low=reach()
  settleStream(outlet,outflow(158))
  expect(reach()).toBeGreaterThan(low)
  expect(outlet.pool.y).toBe(0)
})

it('projects strikes onto the actual wood, metal trim and sculpture geometry',()=>{
  const g=new GameSimulation(1)
  const faces=visibleFaces(g.maze)
  const sites=carvingSites(g.maze,{lamps:[],spawn:g.entrance},1,new Map([[faces[0],0]]),faces.slice(-60))
  const board=sites.find(s=>s.kind==='shield')!,lion=sites.find(s=>s.kind==='lion')!
  expect(carvingContact(lion,lion.face.point(0,1.19,ARROW_RADIUS))?.kind).toBe('iron')
  expect(carvingContact(board,board.face.point(.61,1.59,ARROW_RADIUS))).toBeUndefined()
  const surfaces=new Set<string>()
  for(let i=-18;i<=18;i++)for(let j=0;j<6;j++){
    const hit=carvingContact(board,board.face.point(i*.015,1.44+.11*j,ARROW_RADIUS))
    if(!hit)continue
    surfaces.add(hit.kind)
    expect(hit.depth).toBeGreaterThan(0)
    expect(hit.depth).toBeLessThan(ARROW_RADIUS)
  }
  expect(surfaces).toEqual(new Set(['shield','iron']))
})
