import { STEP } from '../config/balance'
import { sweep } from '../core/collision'
import { clamp, distance } from '../core/math'
import { center } from '../core/maze'
import type { Reel, TrackedFlight, FilmEvent } from '../core/Reel'
import { contactDelay } from '../core/slashTiming'
import type { Actor, Arrow, Maze, Vec3 } from '../core/types'
import { displayArrow, shotMount } from './Effects'
import { orbit, type Lens } from './PhotographicLens'

export type Range = {first:number; last:number}
type Beat=Range & {start:number; end:number; camera:'draw'|'dart'|'impact'|'release'; flight?:TrackedFlight}
type Cue={tick:number; event:FilmEvent}
const railSpacing=4
const ease=(t:number)=>t*t*(3-2*t)
const mix=(a:number,b:number,u:number)=>a+(b-a)*u

/** The fractional terminal step belongs to the contact, not to the
 * disappearing arrow array. This lookup also handles a returned shaft. */
export function track(reel:Reel,maze:Maze,flight:TrackedFlight,t:number){
  const {id,first,last}=flight
  const n=clamp(Math.ceil(t),first,last)
  const impact=last<reel.last?reel.get(last+1).events.find(e=>e.flight?.id===id):undefined
  const terminal=last+(impact?.arrival??0)
  const a=t>last && impact?.flight ? impact.flight : reel.get(n).arrows.find(a=>a.id===id)
  if(!a)return
  const alpha=t>last && impact ? (t>=terminal ? impact.arrival??1 : t-last) : clamp(t-n+1,0,1)
  const release=reel.get(first).events.find(e=>e.type==='shot'&&e.actor===a.owner)
  const mount=release&&shotMount(release)
  return {a:displayArrow(a,alpha,maze,mount?.tip,mount?.nock),moving:t>=first && t<terminal}
}

export function shaftCentre(maze:Maze,a:Arrow,lift=0) {
  const r=.363/Math.max(.01,Math.hypot(a.velocity.x,a.velocity.y,a.velocity.z))
  const p={x:a.x-a.velocity.x*r,y:clamp(a.y-a.velocity.y*r+lift,.18,3.47),z:a.z-a.velocity.z*r}
  return sweep(maze,a,p,[],-1,.015)?{x:a.x,y:clamp(a.y,.18,3.47),z:a.z}:p
}

function choose(reel:Reel,requested?:number) {
  let score=0,best:Cue|undefined
  for(let tick=reel.first;tick<=reel.last;tick++){
    for(const event of reel.get(tick).events){
      const e=event
      let weight=0
      if(e.source===0 && e.type==='shatter' && e.actor!==0)weight=11
      if(e.source===0 && e.type==='hurt')weight=e.returned?13:e.lethal?10:e.armorBroken?7:4
      if(e.actor===0){
        if(e.type==='chime')weight=9
        if(e.type==='deflect')weight=12
        if(e.type==='shatter')weight=7
        if(e.type==='kick')weight=6
        if(e.type==='impact')weight=e.extinguished?8:3
        if(e.type==='slash'||e.type==='evade')weight=1
      }
      if(!weight)continue
      if(requested!==undefined && Math.abs(tick-requested)<3)weight+=20
      if(weight>=score){best={tick,event};score=weight}
    }
  }
  return best
}

function nearby(reel:Reel,t:number,id:number){
  let first=t,last=t
  while(first>reel.first&&reel.get(first-1).arrows.some(a=>a.id===id))first--
  while(last<reel.last&&reel.get(last+1).arrows.some(a=>a.id===id))last++
  if(last-first<3 || !reel.get(first).arrows.some(a=>a.id===id))return
  return {first,last,id}
}

function focusOf(p:Actor,yaw:number,lead:number) {
  return {x:p.x+Math.sin(yaw)*lead,y:p.y+p.height*(p.hp?.64:.33),z:p.z+Math.cos(yaw)*lead}
}

/** A short edit assembled entirely from the current reel. The line of
 * action stays on the same side across each cut. All times are in ticks,
 * including the variable-rate playback clock used by the offline encoder. */
export class ReelCut {
  private readonly beats:Beat[]=[]
  readonly first:number
  readonly last:number
  readonly event?:FilmEvent
  private readonly hit:number
  private readonly facing:number
  private readonly side:number
  private readonly subject:Vec3
  readonly duration:number

  constructor(private reel:Reel,private maze:Maze,requested?:number) {
    const cue=choose(reel,requested)
    const tick=cue?.tick??Math.round(mix(reel.first,reel.last,.58))
    const moment=reel.get(tick), p=moment.actors[0]
    const event=this.event=cue?.event
    const swing=moment.events.find(e=>e.actor===0&&e.type==='slash')
    const flight=event?.flight && tick>reel.first ? nearby(reel,tick-1,event.flight.id):undefined
    const delay=event?.arrival!==undefined ? event.arrival-1 :
      swing&&event?contactDelay(swing,swing.yaw??p.yaw,swing.side??1,event)/STEP:0
    this.hit=clamp(tick+delay,reel.first,reel.last)
    const origin=flight ? flight.first : this.hit
    this.first=Math.max(reel.first,Math.floor(origin-(flight?64:72)))
    this.last=Math.min(reel.last,Math.ceil(this.hit+(event?.type==='chime'?108:78)))
    this.subject=event?.hit ?? (event?{x:event.x,y:event.y??p.y+1.07,z:event.z}:focusOf(p,p.yaw,0))
    this.facing=event?.type==='evade'||event?.type==='kick'?event.yaw??p.yaw:
      event?.flight?Math.atan2(event.flight.velocity.x,event.flight.velocity.z):p.yaw
    let time=0,at=this.first
    const add=(to:number,camera:Beat['camera'],speed:number,flight?:TrackedFlight)=>{
      const last=Math.min(this.last,to)
      if(last<=at)return
      const length=(last-at)/speed
      this.beats.push({first:at,last,start:time,end:time+length,camera,flight})
      time+=length
      at=last
    }
    if(flight && this.hit-flight.first>3){
      add(flight.first,'draw',.76)
      const span=this.hit-flight.first
      const contact=event?.extinguished?Math.min(2.6,span*.23):0
      add(this.hit-contact,'dart',clamp(span/(54+1.25*span),.084,.54),flight)
    }else if(event){
      add(this.hit-10,'draw',.84)
    }
    if(event?.type==='deflect'){
      const arrow=moment.arrows.find(a=>a.returned&&a.owner===0&&a.age===0)
      const back=arrow&&nearby(reel,tick,arrow.id)
      add(back?tick+2:this.hit+9,'impact',.16)
      if(back)add(back.last+.3,'dart',.22,back)
    }else if(event?.type==='evade'||event?.type==='kick'){
      add(this.hit+19,'impact',.227)
    }else if(event?.extinguished){
      add(this.hit+12,'impact',.162)
    }else if(event?.type==='shatter'){
      add(this.hit+18,'impact',.161)
    }else if(event){
      add(this.hit+(event.type==='chime'?18:14),'impact',event.type==='chime'?.32:.24)
    }
    add(this.last,'release',.68)
    this.duration=time
    this.side=this.chooseSide()
    if(event?.type==='evade'||event?.type==='kick'){
      const room=this.planBurst()
      // A second turn can trap the first arc even if the takeoff was
      // clear. Check the opposite side only if we might crop the actor.
      if(room<2.1){
        const pans=this.pans,boom=this.boom
        this.pans=this.boom=undefined
        this.side=-this.side
        if(this.planBurst()<room){
          this.side=-this.side
          this.pans=pans
          this.boom=boom
        }
      }
    }
  }

  // A shot can be scrubbed backwards, replayed at another speed or encoded
  // from the middle. Plan against the whole recorded burst once, without a
  // spring whose result would depend on which frame was visited last.
  private pans?:Float64Array
  private boom?:Float64Array

  private panAt(t:number) {
    const pans=this.pans
    if(!pans)return 0
    const at=clamp(this.elapsed(t)/railSpacing,0,pans.length-1)
    const i=Math.floor(at),w=at-i
    const p=(k:number)=>pans[clamp(i+k,0,pans.length-1)]
    // A uniform cubic B-spline keeps velocity continuous through each key.
    return (p(-1)*(1-w)**3+p(0)*(4-6*w*w+3*w**3)+p(1)*(1+3*w+3*w*w-3*w**3)+p(2)*w**3)/6
  }

  private room(focus:Vec3,lens:Lens,yaw:number,spread:number) {
    // Include both sides of the lens. A clear centre ray can still leave
    // a large slab of masonry just inside a corner of the image.
    // The softer .118 m projectile exception in orbit() would hide a
    // corner from the planner until the first interpolated movement.
    let open=lens.radius
    const horizontal=Math.cos(lens.tilt)
    for(let i=-1;i<=1;i++){
      const angle=yaw+i*spread,back=lens.radius*horizontal
      const eye={x:focus.x-back*Math.sin(angle),y:focus.y,z:focus.z-back*Math.cos(angle)}
      const wall=sweep(this.maze,focus,eye,[],-1,.285)
      if(wall)open=Math.min(open,distance(focus,wall.point)/horizontal)
    }
    return open
  }

  private planBurst() {
    // Find the least obstructed track close to the authored arc. Adjacent
    // keys are four output frames apart and can differ by at most 7.5°.
    const n=Math.ceil(this.duration/railSpacing)+1,centre=24,count=2*centre+1
    const route=new Uint8Array(n*count)
    let score=new Float64Array(count),next=score.slice()
    for(let i=0;i<n;i++){
      const t=this.source(i*railSpacing),p=this.reel.get(Math.round(t)).actors[0]
      const {focus,lens}=this.camera(t,p)
      for(let a=0;a<count;a++) {
        const shift=(a-centre)*Math.PI/centre
        const room=this.room(focus,lens,lens.yaw+shift,.135)/lens.radius
        let best=score[a],prev=a
        for(let k=Math.max(a-1,0);k<=Math.min(a+1,count-1);k++){
          const value=score[k]-.65
          if(value>best){best=value;prev=k}
        }
        const cost=.08*shift*shift+1.4*(1-room)**2+280*Math.max(0,.61-room)**2
        next[a]=best-cost
        route[i*count+a]=prev
      }
      const swap=score;score=next;next=swap
    }
    const pans=new Float64Array(n)
    let a=score.indexOf(Math.max(...score))
    for(let i=n-1;i>=0;i--){
      pans[i]=(a-centre)*Math.PI/centre
      a=route[i*count+a]
    }
    this.pans=pans

    // Cap the travel of the camera arm in screen time in both directions.
    // Pull in before the corner and ease out after it, even when the centre
    // ray suddenly gains several metres of clearance.
    let nearest=Infinity
    const arm=new Float64Array(this.last-this.first+1)
    for(let i=0;i<arm.length;i++){
      const t=this.first+i,p=this.reel.get(t).actors[0]
      const {focus,lens}=this.camera(t,p)
      arm[i]=Math.max(.118,this.room(focus,lens,lens.yaw,.105))
      nearest=Math.min(nearest,arm[i]/p.scale)
    }
    for(const dir of [1,-1]){
      const first=dir===1?0:arm.length-1
      let time=this.elapsed(first+this.first)
      for(let i=first+dir;i>=0&&i<arm.length;i+=dir){
        const next=this.elapsed(i+this.first)
        arm[i]=Math.min(arm[i],arm[i-dir]+.044*Math.abs(next-time))
        time=next
      }
    }
    this.boom=arm
    return nearest
  }

  private chooseSide(){
    let best=0,side=-1
    for(const sign of [-1,1]){
      let score=0
      for(const beat of this.beats){
        for(let i=0;i<=8;i++){
          const t=mix(beat.first,beat.last,i/8)
          const p=this.reel.get(Math.round(t)).actors[0]
          const {focus,lens}=this.camera(t,p,sign)
          const ratio=distance(focus,orbit(this.maze,focus,lens))/lens.radius
          score+=Math.min(1,ratio)-Math.max(0,.63-ratio)*3.6
          if(this.event?.type==='evade'||this.event?.type==='kick')score-=.155*Math.cos(lens.yaw-p.yaw)
        }
      }
      if(sign===-1||score>best){best=score;side=sign}
    }
    return side
  }

  source(time:number){
    const b=this.beats.find(b=>time<b.end)
    return b?mix(b.first,b.last,clamp((time-b.start)/(b.end-b.start),0,1)):this.last
  }
  elapsed(t:number){
    const b=this.beats.find(b=>t<b.last)
    return b?mix(b.start,b.end,clamp((t-b.first)/(b.last-b.first),0,1)):this.duration
  }

  camera(t:number,p:Actor,sign=this.side):{focus:Vec3;lens:Lens;shaft?:Arrow}{
    const event=this.event
    const beat=this.beats.find(b=>t<b.last)??this.beats.at(-1)
    const phase=beat?clamp((t-beat.first)/(beat.last-beat.first),0,1):1
    const u=ease(phase)
    const yaw=this.facing
    const shot='story'
    if(event?.type==='evade'||event?.type==='kick'){
      // A static contact lens would keep looking at the take-off point.
      // Track the actual body through the apex, the slide and the landing.
      // Compose in source time, continuous even when playback speed changes.
      const dt=t-this.hit
      const approach=ease(clamp((dt+61)/57,0,1))
      const sweep=ease(clamp((dt+6)/33,0,1))
      const settle=ease(clamp((dt-27)/45,0,1))
      const elevation=clamp(p.y/2.12,0,1)
      const centre=focusOf(p,p.yaw,0)
      centre.y=p.y+p.height*(.514-.054*elevation)
      const radius=p.scale*(3.84+1.29*approach+.34*elevation-.58*settle)
      const angle=sign*(2.27-.42*approach-.67*sweep-.26*settle)
      let arm=radius
      if(this.boom){
        const frame=clamp(t-this.first,0,this.boom.length-1)
        arm=Math.min(radius,mix(this.boom[Math.floor(frame)],this.boom[Math.ceil(frame)],frame%1))
      }
      // Keep actor size stable as the camera moves nearer the wall.
      const focal=(33.6+1.8*approach-2.7*elevation-3.21*sweep)*clamp(arm/radius,.52,1)
      return {focus:centre,lens:{shot,yaw:yaw+angle+this.panAt(t),tilt:.093-.19*approach-.062*elevation+.18*settle,
        radius:arm,focal,lift:0}}
    }
    if(beat?.flight){
      const arrow=track(this.reel,this.maze,beat.flight,t)
      if(arrow){
        const a=arrow.a,v=a.velocity
        const side=event?.type==='deflect' && a.returned ? -sign:sign
        return {focus:shaftCentre(this.maze,a),shaft:arrow.moving?a:undefined,
          lens:{shot,yaw:Math.atan2(v.x,v.z)+side*(.84+.39*Math.sin(Math.PI*phase)),tilt:.17-.115*u,
            radius:1.55+.19*u,focal:38,lift:0}}
      }
    }
    if(beat?.camera==='draw'){
      const look=event?.type==='deflect'?p.yaw:yaw
      const focus=focusOf(p,look,.16)
      if(sweep(this.maze,{x:p.x,y:focus.y,z:p.z},focus,[],-1,.14)) {
        focus.x=p.x; focus.z=p.z
      }
      focus.y+=.14*u
      return {focus,lens:{shot,yaw:look+sign*(1.96+.31*u),tilt:.045-.078*u,
        radius:mix(3.82,2.54,u)*p.scale,focal:mix(35,42,u),lift:0}}
    }
    if(event?.type==='chime' && event.plaza!==undefined){
      const square=center(this.maze.plazas[event.plaza])
      const facing=(event.yaw??0)+Math.PI
      const d=clamp((t-this.hit)/Math.max(48,this.last-this.hit),0,1)
      const k=ease(Math.min(1,d*1.38))
      const q=1-(1-d)**2
      const focus={x:mix(event.x,square.x,k*.79),y:mix(1.23,2.39,q),z:mix(event.z,square.z,k*.79)}
      return {focus,lens:{shot,yaw:facing+sign*(.47-.18*q),tilt:mix(.102,-.066,q),
        radius:mix(2,7.8,q),focal:mix(32,18,q),lift:0}}
    }
    if(event?.extinguished){
      // Cut to the lantern before the point reaches the chimney, so the
      // viewer sees the warm stone lose its source. Follow the fallen
      // fragments to the ground, leaving the cage in the top of frame.
      const age=clamp((t-this.hit)/63,0,1)
      const descend=ease(clamp((age-.08)*1.12,0,1))
      const focus={x:this.subject.x,y:this.subject.y-1.31*descend,z:this.subject.z}
      const look=yaw+sign*(.77-.44*descend)
      return {focus,lens:{shot,yaw:look,tilt:.046+.22*age,radius:1.52+1.96*descend,
        focal:34-11*descend,lift:0}}
    }
    if(event?.type==='shatter'){
      // Let the silhouette of the broken shaft cross the bright lip,
      // then pull back to reveal the rest of the moving shell.
      const age=clamp((t-this.hit)/58,0,1)
      const back=ease(age)
      const axis=event.incoming
      const drift=1-Math.exp(-age*3.12)
      const focus={x:this.subject.x+(axis?.x??0)*.026*drift,
        z:this.subject.z+(axis?.z??0)*.026*drift,
        y:clamp(this.subject.y+.052+.225*drift-.58*back,.42,2.5)}
      return {focus,lens:{shot,yaw:yaw+sign*(1.09+.51*age),tilt:.107+.18*back,
        radius:mix(1.82,5.48,back),focal:mix(35,21,back),lift:0}}
    }
    if(beat?.camera==='impact'||event?.type==='hurt'||event?.type==='impact'){
      const age=clamp((t-this.hit+8)/72,0,1)
      const q=ease(age)
      // Pull through the contact and keep the client-side physical debris
      // in frame even after the original victim has disappeared.
      const focus={...this.subject,y:clamp(this.subject.y+.14-.33*q,.28,2.8)}
      const distanceToActor=distance(p,focus)
      const near=distanceToActor<3.9&&event?.type==='hurt'&&!event.flight
      if(near) {
        const w=.36*q
        focus.x=mix(focus.x,p.x,w)
        focus.z=mix(focus.z,p.z,w)
      }
      return {focus,lens:{shot,yaw:yaw+sign*(.74+.46*q),tilt:mix(.04,.19,q),
        radius:mix(2.4,near?5.1:4.22,q),focal:mix(34,28,q),lift:0}}
    }
    return {focus:focusOf(p,yaw,0),lens:{shot,yaw:yaw+sign*(.6+.7*u),tilt:.17-.24*u,
      radius:mix(3,4.8,u)*p.scale,focal:31,lift:0}}
  }
}
