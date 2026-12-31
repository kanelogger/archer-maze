import { expect, it } from 'vitest'
import { drillInput, prepareDrill } from '../core/Drills'
import { Reel } from '../core/Reel'
import { ReplayRecorder } from '../core/soloReplay'
import type { Maze } from '../core/types'
import { hasLineOfSight } from '../core/collision'
import { splitGeometry } from '../scene/CompareTakes'
import { orbit } from '../scene/PhotographicLens'
import { ReelCut } from '../scene/ReelCut'

it.each([[1920,1080],[854,480],[390,844],[393,853],[1049,699],[3840,2160],[1201,1201]])(
  'fits two centre crops without padding or stretching at %ipx × %ipx',(w,h)=>{
    const {x,y,width,height,dx,dy,vertical,focalRatio}=splitGeometry(w,h)
    expect(width+dx).toBe(w)
    expect(height+dy).toBe(h)
    expect(Math.abs(2*x+width-w)).toBeLessThanOrEqual(1)
    expect(Math.abs(2*y+height-h)).toBeLessThanOrEqual(1)
    expect(2*width-w).toBeLessThanOrEqual(vertical?w:1)
    expect(2*height-h).toBeLessThanOrEqual(vertical?1:h)
    expect(focalRatio).toBeGreaterThanOrEqual(.5)
    expect(focalRatio).toBeLessThanOrEqual(1)
  },
)

it.each([['crossing',397],['wall',128]] as const)('tracks the whole %s burst including the jump above its takeoff point',(id,tick)=>{
  const {plan,seed,role,recording}=prepareDrill(id)
  const {source}=plan
  const {maze}=recording.branch(seed,role,plan.first).game
  const cut=new ReelCut(source,maze,tick)
  expect(cut.event?.type).toBe(id==='wall'?'kick':'evade')
  const samples=[]
  for(let t=tick-1;t<=tick+29;t++) {
    const p=source.get(t).actors[0]
    const {lens,focus}=cut.camera(t,p)
    const eye=orbit(maze,focus,lens)
    expect(hasLineOfSight(maze,eye,focus)).toBe(true)
    expect(focus.y).toBeGreaterThan(p.y+.4*p.height)
    expect(focus.y).toBeLessThan(p.y+.6*p.height)
    const d=Math.hypot(eye.x-focus.x,eye.z-focus.z)
    const h=Math.hypot(d,eye.y-focus.y)
    const focal=lens.focal*Math.max(.52,Math.min(1,h/lens.radius))
    const tilt=Math.atan2(focus.y-eye.y,d)
    for(const y of [p.y,p.y+p.height]) {
      const angle=Math.atan2(y-eye.y,d)-tilt
      const normalized=.5-Math.tan(angle)*focal/24
      samples.push(normalized)
    }
  }
  expect(Math.min(...samples)).toBeGreaterThan(.06)
  expect(Math.max(...samples)).toBeLessThan(.94)
})

function sampleBurst(source:Reel,maze:Maze,cut:ReelCut){
  const camera=(frame:number)=>{
    const t=cut.source(frame),a=source.get(Math.floor(t)).actors[0],b=source.get(Math.ceil(t)).actors[0]
    const u=t-Math.floor(t)
    const actor={...b,x:a.x+(b.x-a.x)*u,y:a.y+(b.y-a.y)*u,z:a.z+(b.z-a.z)*u}
    const {focus,lens}=cut.camera(t,actor)
    return {eye:orbit(maze,focus,lens),lens,focus}
  }
  const frames=Array.from({length:Math.ceil(cut.duration)+1},(_,i)=>camera(i))
  let biggest=0,nearest=Infinity
  for(let i=1;i<frames.length;i++){
    const {eye,focus}=frames[i],prev=frames[i-1].eye
    biggest=Math.max(biggest,Math.hypot(eye.x-prev.x,eye.y-prev.y,eye.z-prev.z))
    nearest=Math.min(nearest,Math.hypot(eye.x-focus.x,eye.y-focus.y,eye.z-focus.z))
  }
  return {camera,frames,biggest,nearest}
}

it('prevents a one-frame pullback when a kick clears the corner and reproduces arbitrary seeks',()=>{
  const {plan,seed,role,recording}=prepareDrill('wall')
  const {source}=plan
  const {maze}=recording.branch(seed,role,plan.first).game
  const cut=new ReelCut(source,maze,128)
  const {camera,frames,biggest,nearest}=sampleBurst(source,maze,cut)
  // In the original cut the centre ray opens up at about 148.7 ticks.
  // The eye travels 1.42 m in a single output frame and a wall fills 31%.
  expect(biggest).toBeLessThan(.16)
  expect(nearest).toBeGreaterThan(3.5)
  for(const frame of [205,81,0,200,204,2,205])expect(camera(frame)).toEqual(frames[frame])
})

it.each([
  [934,'archer',.43065],
  [1011,'archer',3.34015],
  [3090,'assassin',5.999],
] as const)('keeps the camera out of the return lane on seed %i', (seed,role,yaw)=>{
  const take=new ReplayRecorder(),reel=new Reel()
  for(let t=1;t<=210;t++){
    const keys=drillInput('wall',t)
    keys.yaw=yaw
    // Walk into a corner just before or after the horizontal burst.
    if(role==='archer' ? t>=137&&t<192 : t>=54&&t<100)keys.f=1
    take.record(keys)
  }
  const play=take.branch(seed,role,210)
  let cue=0
  while(play.advance()){
    if(play.game.tick>=48)reel.record(play.game)
    for(const e of play.game.events)
      if(!e.actor&&(e.type==='kick'||e.type==='evade'))cue=play.game.tick
  }
  expect(cue).toBeGreaterThan(0)
  const {maze}=play.game
  const shot=sampleBurst(reel,maze,new ReelCut(reel,maze,cue))
  expect(shot.nearest).toBeGreaterThan(2.65)
  expect(shot.biggest).toBeLessThan(.31)
})
