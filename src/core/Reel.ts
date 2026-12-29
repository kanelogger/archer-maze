import { SPEEDS, STEP } from '../config/balance'
import { cadence } from './gait'
import type { GameSimulation } from './GameSimulation'
import type { Actor, Arrow, Crystal, GameEvent, Orb } from './types'

// Six seconds plus a short hidden lead-in for the wrists, running gait and
// contact reactions. This is an in-memory circular buffer, never saved or
// sent to the leaderboard. No new simulation, RNG or input on the live game.
export const secondsOnFilm = 6
export const keyInterval=24
const preRoll = 42+keyInterval
export const capacity = Math.round(secondsOnFilm / STEP) + preRoll + 1
export type KeyMoment = { tick:number; label:string }
export type TrackedFlight = { first:number; last:number; id:number }
export type Highlight = { tick:number; label:string; score:number }
export interface Still {
  tick: number
  actors: Actor[]
  orbs: Orb[]
  arrows: Arrow[]
  crystals: Crystal[]
  events: GameEvent[]
  bells: Int32Array
  stride: Float64Array
  alert: number
}

function createStill(): Still {
  return {tick:-1,actors:[],orbs:[],arrows:[],crystals:[],events:[],bells:new Int32Array(3),stride:new Float64Array(8),alert:0}
}

function copyRows<T extends object>(rows: readonly T[], target: T[]) {
  for(let i=0;i<rows.length;i++){
    if (target[i]) Object.assign(target[i],rows[i])
    else target.push({...rows[i]})
  }
  target.length=rows.length
}

export class Reel {
  private readonly frames = new Array<Still>(capacity)
  private readonly stride = new Float64Array(8)
  private pending?: Highlight
  best?: { mark: Highlight; reel: Reel }
  private start = -1
  last = -1
  get first() { return Math.max(this.start,this.last-(capacity-preRoll-1)) }

  record(game: GameSimulation) {
    const t=game.tick
    if (this.last === t) return
    if(this.start<0 || t!==this.last+1) {
      this.start=t
      this.pending=undefined
      this.stride.fill(0)
    }
    const slot=t%capacity
    // A highlight pins the worn half of this ring. Copy on overwrite,
    // not all 403 frames at the very moment a kill lands.
    if(!this.frames[slot] || this.frames[slot]===this.best?.reel.frames[slot])this.frames[slot]=createStill()
    const frame=this.frames[slot]
    this.last=frame.tick=t
    copyRows(game.actors,frame.actors)
    frame.stride.set(this.stride)
    for (const p of game.actors) {
      if(p.hp)this.stride[p.id]+=STEP*cadence(Math.min(2,Math.hypot(p.vx,p.vz)/SPEEDS[0]))
      else this.stride[p.id]=0
    }
    copyRows(game.orbs,frame.orbs)
    const crystals=frame.crystals
    for (let i=0;i<game.crystals.length;i++) {
      const c=game.crystals[i]
      const gem=crystals[i]
      if(!gem) crystals.push({...c})
      else {
        gem.x=c.x; gem.z=c.z; gem.id=c.id; gem.value=c.value
        gem.natural=c.natural; gem.age=c.age; gem.chime=c.chime; gem.pull=c.pull
      }
    }
    crystals.length=game.crystals.length
    for(let i=0;i<game.arrows.length;i++){
      const a=game.arrows[i]
      const saved=frame.arrows[i]
      if(!saved) frame.arrows.push({...a,velocity:{...a.velocity}})
      else {
        const v=saved.velocity
        Object.assign(saved,a)
        saved.velocity=Object.assign(v,a.velocity)
        saved.claw=a.claw
        saved.charged=a.charged
        saved.returned=a.returned
        saved.life=a.life
        saved.recalled=a.recalled
      }
    }
    frame.arrows.length=game.arrows.length
    frame.events.length=0
    for (const e of game.events) {
      const event={...e}
      if(e.hit) event.hit={...e.hit}
      if(e.flight) event.flight={...e.flight,velocity:{...e.flight.velocity}}
      if(e.incoming) event.incoming={...e.incoming}
      if(e.crystal) event.crystal={...e.crystal}
      frame.events.push(event)
    }
    frame.bells.set(game.chimes.last)
    frame.alert=0
    for (let i=1;i<game.actors.length;i++) if(game.botAlert(i)) frame.alert|=1<<i
    this.bookmark(game)
  }

  private bookmark(game: GameSimulation) {
    const {tick,history,actors}=game
    const choose=(label:string,score:number)=>{
      if(score<=(this.best?.mark.score??0)||score<=(this.pending?.score??0))return
      this.pending={tick,label,score}
    }
    for(const e of game.events) {
      if(!e.actor && e.type==='chime')choose('鸣钟夺晶',3)
      if(!e.actor && e.type==='deflect')choose('刀锋弹反',6)
      if(e.source!==0)continue
      if(e.type==='hurt'){
        if(e.armorBroken)choose('击碎护甲',4)
        if(e.returned)choose('回箭反击',9)
      }
      if(e.type!=='kill')continue
      const d=Math.hypot(e.x-actors[0].x,e.z-actors[0].z)
      if(e.returned) choose('弹反绝杀',24)
      else if(history.chain>1)choose(history.chain+' 连杀',14+history.chain)
      else if(history.clutch)choose('残血反击',14)
      else if(d>=10)choose('远射击败',10+Math.min(3,d/10))
      else choose(actors[0].role==='archer'?'一箭制胜':'刀锋突袭',7+Math.min(1,d/10))
    }
    if(!this.pending || (!game.done && tick-this.pending.tick<Math.round(1.8/STEP)))return
    const clip=new Reel()
    clip.start=Math.max(this.start,tick-capacity+1)
    clip.last=tick
    for(let i=clip.start;i<=tick;i++) clip.frames[i%capacity]=this.get(i)
    this.best={reel:clip,mark:this.pending}
    this.pending=undefined
  }

  get(t:number):Still {
    if(!Number.isInteger(t)||t<this.start||t>this.last||t<=this.last-capacity)
      throw Error('Frame outside local replay')
    return this.frames[t%capacity]
  }

  leadIn(t:number) {return Math.max(this.start,this.last-capacity+1,t-preRoll)}

  // The UI offers the most recent release with enough time in flight to
  // photograph, including an arrow fired before the visible range.
  lastFlight(): TrackedFlight | undefined {
    for (let t=this.last;t>=this.first && t>=0;t--){
      const arrows=this.get(t).arrows
      for(let i=arrows.length-1;i>=0;i--){
        const a=arrows[i]
        if(a.owner) continue
        // A reflected arrow is born at age zero on the parry tick. A
        // release from a bow has already travelled one step by then.
        let first=t
        while(first>this.first && this.get(first-1).arrows.some(row=>row.id===a.id)) first--
        if(t-first>=2)return {id:a.id,first,last:t}
      }
    }
  }

  notes() {
    const marks: KeyMoment[]=[]
    for(let t=this.first;t<=this.last && t>=0;t++){
      for(const e of this.get(t).events) {
        if(e.actor!==0 && e.source!==0)continue
        const label = e.type==='chime'?'鸣钟':e.type==='kill'?(e.actor?'击败':'阵亡'):
          e.type==='shot'?'放箭':e.type==='slash'?'挥刀':e.type==='level'?'升级':
          e.type==='deflect'?'弹反':e.type==='evade'?'闪步':e.type==='hurt'&&e.armorBroken?'破甲':''
        if (!label) continue
        const previous=marks.at(-1)
        if(previous && t-previous.tick<10) {
          if (e.type==='kill'||e.type==='chime'||e.type==='level'||e.type==='deflect')Object.assign(previous,{label,tick:t})
        } else marks.push({tick:t,label})
      }
    }
    return marks
  }
}
