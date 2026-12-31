import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { ARROW_RADIUS, FULL_SPEED, GRAVITY, STEP } from '../config/balance'
import { moveCircle, sweep } from '../core/collision'
import { gongDepth, type Face } from '../core/Courtyard'
import type { Scar } from './ImpactTraces'
import { clamp, distanceSq, rng } from '../core/math'
import type { Actor, Arrow, GameEvent, Maze, Vec2, Vec3 } from '../core/types'
import type { Parts } from './Atelier'
import { feathers } from './Bow'
import { bladeFrame } from './Broadhead'
import { gateContact } from './Gate'
import { carvingContact, type CarvingSite } from './Carvings'

const length=.95
const wood=0xd3a96d, serving=0x542828, bronze=0xba873e
const crest=[0xfeefd1,0xccabd8,0x8cc0d3,0xbdcea3,0xf2c279,0xe7c6db,0xdc855b,0xc3c979]
const vector=(v:Vec3)=>new V(v.x,v.y,v.z)
function resetSlot(b: Parts) {
  b.point.slot=b.timber.slot=b.iron.slot=b.brass.slot=b.hide.slot=b.plumes.slot=b.glints.slot=1
}

/** Lowest lateral mode of a free shaft. The two nodes (near the
 * quarter-points) stay on the ballistic line. Geometry only, never modify
 * the continuous trajectory, sweep timing or server damage. */
export function shaftBend(u:number,seconds:number,speed:number) {
  const energy=clamp(speed/FULL_SPEED,0,1)
  const mode=Math.cos(Math.PI*2*u)-.16
  return .019 * mode * energy * Math.exp(-seconds*10.5)*Math.sin(seconds*143)
}

function nock(b:Parts,tail:V,dir:V,scale:number,id:number,roll:number) {
  const tip=tail.add(dir.scale(.053))
  feathers(b,tail.add(dir.scale(.205)),tip,scale,crest[id%8],roll)
  b.hide.link(tail,tip,.016*scale,serving)
  b.brass.link(tail.add(dir.scale(.009)),tail.add(dir.scale(.016)),.017*scale,bronze)
  b.hide.link(tail.add(dir.scale(.206)),tail.add(dir.scale(.224)),.0145*scale,serving)
}

function broadhead(b:Parts,tip:V,dir:V,scale:number,roll:number,tint?:number) {
  const at=(d:number)=>tip.subtract(dir.scale(d))
  const x=new V(dir.z,0,-dir.x).normalize()
  const blade=V.Cross(x,dir).scaleInPlace(Math.cos(roll)).addInPlace(x.scale(Math.sin(roll))).scaleInPlace(.035*scale)
  const shoulder=at(.089)
  b.point.add(tip,scale,scale,scale,0xffffff,bladeFrame(dir,blade))
  b.iron.link(at(.106),at(.048),.0165*scale,0x97a8b0)
  b.brass.link(at(.101),at(.092),.021*scale,bronze)
  b.brass.link(at(.079),at(.076),.0195*scale,0xd5b476)
  b.hide.link(at(.127),at(.101),.0184*scale,serving)
  b.brass.link(at(.129),at(.126),.0192*scale,bronze)
  if(tint) {
    for(const sign of [-1,1]){
      const wing=shoulder.add(blade.scale(sign))
      b.glints.link(V.Lerp(wing,tip,.41),tip,.0036*scale,tint)
    }
    b.glints.add(tip,.011*scale,.014*scale,.011*scale,tint)
  }
}

export function flyingArrow(b:Parts,a:Arrow,speed:number,tint:number|undefined,scale:number) {
  resetSlot(b)
  const dir=vector(a.velocity).scaleInPlace(1/speed)
  const side=new V(dir.z,0,-dir.x).normalize()
  const tip=vector(a)
  const roll=a.id*2.4+a.age*speed*.79
  const at=(u:number)=>tip.subtract(dir.scale(length*(1-u))).addInPlace(side.scale(shaftBend(u,a.age,speed)))
  const tail=at(0)
  const joints=a.age<.31?7:1
  let prev=tail
  for(let i=1;i<=joints;i++) {
    const next=at(i*.907/joints)
    b.timber.link(prev,next,.0165*scale,wood)
    prev=next
  }
  const shaft=at(.21).subtract(tail).normalize()
  nock(b,tail,shaft,scale,a.owner,roll)
  broadhead(b,tip,dir,scale,roll,tint)
  return tail
}

type GateFace = Face & { detailed?:boolean }
export type StrikeMaterial='oak'|'stone'|'paving'|'iron'|'shield'|'glass'
function solidAt(doors:GateFace[],p:Vec3,sites:readonly CarvingSite[]=[]):{ kind:StrikeMaterial; depth:number } {
  if(p.y<.025)return {kind:'paving',depth:0}
  for (const site of sites) {
    const hit = carvingContact(site, p)
    if (hit) return hit
  }
  for(const face of doors){
    const c=face.point(0,0,ARROW_RADIUS)
    const nx=Math.sin(face.yaw),nz=Math.cos(face.yaw)
    const x=p.x-c.x,z=p.z-c.z
    if(Math.abs(nx*x+nz*z)>.013)continue
    const across=x*nz-z*nx
    if(face.detailed){
      const spot=gateContact(across,p.y)
      if(spot)return {kind:spot.metal?'iron':'oak',depth:spot.depth}
    }else{
      const u=Math.abs(across)
      if(u<.89 && p.y>.174 && p.y<1.97+Math.sqrt(Math.max(.01,1.17**2-(u+.24)**2))){
        const band=[.55,1.66,2.11].some(y=>Math.abs(p.y-y)<.044 && u<.86 && u>(y>2?.31:.14))
        const brace=Math.abs(p.y-1.19+.068*across)<.068
        if(band || (Math.abs(u-.048)<.016 && p.y<2.33) || (brace && Math.abs(u-.694)<.03))
          return {kind:'iron',depth:brace?.146:.075}
        return {kind:'oak',depth:brace?.128:.05}
      }
    }
  }
  return {kind:'stone',depth:0}
}
export function strikeMaterial(doors:GateFace[],p:Vec3,sites?: readonly CarvingSite[]){
  return solidAt(doors,p,sites).kind
}

type End={p:V;old:V;v:V}
type Piece={
  a:End
  b:End
  owner:number
  span:number
  born:number
  point:boolean
  vane:boolean
  stuck:boolean
  asleep:boolean
  kicked:number
  roll:number
  lastDrop:number
  severed?:boolean
}

function copyPiece(p:Piece):Piece{
  const clone=(a:End)=>({p:a.p.clone(),old:a.old.clone(),v:a.v.clone()})
  return {...p,a:clone(p.a),b:clone(p.b)}
}
const floor=.015
const cap=64
const lifetime=43
function end(p:V,v:V):End {
  return {p,old:p.clone(),v}
}

/** Debris stays visual. Each fragment is a pair of constrained masses,
 * with independent floor response at the ferrule and fletching. Resting
 * shafts sleep until an actual moving boot comes within kicking distance. */
export class ArrowRemains {
  readonly pieces:Piece[]=[]
  readonly scars:Scar[]=[]
  constructor(private maze:Maze, readonly gates:GateFace[], readonly sculpture:readonly CarvingSite[] = []) {}

  capture(){
    return {pieces:this.pieces.map(copyPiece),scars:this.scars.slice()}
  }

  resetFilm(snapshot?:ReturnType<ArrowRemains['capture']>){
    this.pieces.length=this.scars.length=0
    if(snapshot) {
      this.pieces.push(...snapshot.pieces.map(copyPiece))
      this.scars.push(...snapshot.scars)
    }
  }

  bootMark(e:GameEvent,time:number,scale:number) {
    if(!e.hit)return
    const n=new V(e.x-e.hit.x,0,e.z-e.hit.z).normalize()
    const p=vector(e.hit)
    // The arrow material query expects the centre of a swept sphere.
    const {kind,depth}=solidAt(this.gates,p.add(n.scale(ARROW_RADIUS)),this.sculpture)
    const point=p.add(n.scale(depth))
    // Do not float a flat print around the corner of a pier.
    if(Math.max(Math.abs(n.x),Math.abs(n.z))>.999) {
      if(this.scars.length===96)this.scars.shift()
      const yaw=e.yaw??0
      this.scars.push({site:point.add(n.scale(.004)),normal:n,time,surface:kind,
        energy:.8,shear:n.z*Math.sin(yaw)-n.x*Math.cos(yaw),boot:scale})
    }
    return {kind,depth,point}
  }

  strike(e:GameEvent,normal:Vec3,time:number,glass=false):StrikeMaterial {
    const p=e.hit?vector(e.hit):new V(e.x,e.y??1,e.z)
    const {kind,depth}=glass?{kind:'glass' as const,depth:.177}:e.plaza!==undefined ? {kind:'iron' as const,depth:gongDepth} : solidAt(this.gates,p,this.sculpture)
    if(!e.incoming)return kind
    const v=vector(e.incoming)
    const speed=v.length()
    if(speed<.01)return kind
    const n=vector(normal)
    const dir=v.scale(1/speed)
    const stress=Math.max(0,-V.Dot(v,n))
    const tangential=v.add(n.scale(stress))
    const woodSurface=kind==='oak' || kind==='shield'
    const lodged=woodSurface && stress>6.5 && stress/speed>.33
    const snapped=!lodged && kind!=='paving' && stress>28
    const surface=p.add(n.scale(depth-ARROW_RADIUS))
    const head=n.y ? p.add(n.scale(.019)) : surface.add(n.scale(lodged?-.017:.019))
    if(!glass && !n.y && Math.max(Math.abs(n.x),Math.abs(n.z))>.999 && e.plaza===undefined && stress>4) {
      if(this.scars.length===96)this.scars.shift()
      this.scars.push({
        site:surface.add(n.scale(kind==='stone'?.002:.0034)),normal:n,surface:kind,time,
        energy:clamp(stress/FULL_SPEED,.13,1),shear:(n.z*v.x-n.x*v.z)/speed,
      })
    }
    // A second shaft crossing the old point prises it out of the board.
    // It can tumble, be stepped on and make its own landing sounds.
    if(woodSurface && stress>9){
      for(const old of this.pieces) {
        if(!old.stuck || V.DistanceSquared(old.a.p,surface)>.058**2)continue
        old.stuck=false
        old.a.v.copyFrom(n).scaleInPlace(.067*stress)
        old.a.v.y=.44
        old.b.v.copyFrom(tangential).scaleInPlace(.053).addInPlace(n.scale(.93))
        old.b.v.y=-.81
      }
    }
    const offset=lodged?length-.054:length
    const tail=head.subtract(dir.scale(offset))
    const random=rng(0x3151a^Math.round(time*7500)^e.actor^Math.round(p.x*23+p.z*13))
    const spin=new V(dir.z,0,-dir.x).scaleInPlace((random()-.5)*2.3)
    const rebound=tangential.scale(.14).add(n.scale(.105*stress))
    const make=(tip:V,nock:V,hasPoint:boolean,hasTail:boolean)=>{
      if(this.pieces.length>=cap)this.pieces.shift()
      const va=rebound.scale(hasPoint?1:.65).add(spin.scale(hasPoint?.52:-.27))
      const vb=rebound.scale(.41).subtract(spin.scale(.44))
      // A glancing blow carries the nock down the wall, not back into it.
      vb.y+=Math.min(1.57,stress*.042)
      this.pieces.push({
        a:end(tip,va),b:end(nock,vb),
        owner:e.actor,span:V.Distance(tip,nock),born:time,point:hasPoint,vane:hasTail,
        stuck:lodged,asleep:false,kicked:-1,roll:random()*Math.PI,lastDrop:-1,
      })
    }
    if(snapped){
      const fracture=V.Lerp(head,tail,.212+.18*random())
      make(head,fracture.clone(),true,false)
      make(fracture,tail,false,true)
    }else make(head,tail,true,true)
    return kind
  }

  /** A wave grips the shaft at the front. The nock retains more forward
   * velocity than the head. Both pieces then use normal ground contacts. */
  shatter(e: GameEvent, time: number) {
    if (!e.incoming || e.y === undefined) return
    const tip = new V(e.x,e.y,e.z), v = vector(e.incoming)
    const speed = v.length()
    if (speed < .01) return
    const direction = v.scale(1/speed)
    const side = new V(direction.z,0,-direction.x).normalize()
    const nock = tip.subtract(direction.scale(length))
    const fraction = .39 + .11*Math.sin((e.flight?.id ?? e.actor)*4.71)
    const split = V.Lerp(tip,nock,fraction)
    const drift = v.scale(.13)
    const energy=clamp(speed/FULL_SPEED,.21,1)
    const outward = side.scale(1.72+1.34*energy)
    const lift = new V(0,1.58+.96*energy,0)
    for (const point of [true,false]) {
      if (this.pieces.length >= cap) this.pieces.shift()
      const p = point ? tip : split.clone(), q = point ? split : nock
      const ax = point ? drift.scale(.56).subtract(outward) : drift.add(outward).add(lift)
      const bx = point ? drift.subtract(outward).subtract(lift) : drift.scale(1.22).add(outward)
      this.pieces.push({
        a:end(p,ax), b:end(q,bx), span:V.Distance(p,q), owner:e.actor,
        born:time, point, vane:!point, stuck:false, asleep:false, severed:true,
        kicked:-1, roll:time*3.66, lastDrop:-1,
      })
    }
  }

  private move(p:V,v:V) {
    const q=moveCircle(this.maze,p,{x:v.x*STEP,z:v.z*STEP},.019)
    if(Math.abs(q.x-p.x-v.x*STEP)>.00001)v.x*=-.21
    if(Math.abs(q.z-p.z-v.z*STEP)>.00001)v.z*=-.21
    p.set(q.x,p.y+v.y*STEP-.5*GRAVITY*STEP*STEP,q.z)
    v.y-=GRAVITY*STEP
    if(p.y>floor)return 0
    p.y=floor
    v.x*=.76
    v.z*=.76
    const impact=-v.y
    v.y=impact>.48 ? impact*.25 : 0
    return impact
  }

  /** Resolve both endpoints against solids after the length constraint.
   * Remove only the component of relative velocity along the shaft. */
  private constrain(a:End,b:End,span:number) {
    const d=a.p.subtract(b.p)
    const r=Math.max(.0001,d.length())
    d.scaleInPlace(.5/r)
    const rate=2*V.Dot(a.v.subtract(b.v),d)
    const pull=d.scale(r-span)
    for(const point of [a,b]){
      const sign=point===a?-1:1
      const next=moveCircle(this.maze,point.p,{x:sign*pull.x,z:sign*pull.z},.019)
      point.p.set(next.x,Math.max(floor,point.p.y+sign*pull.y),next.z)
      point.v.addInPlace(d.scale(sign*rate))
    }
  }

  step(t:number,landing?:(p:Vec3,energy:number)=>void){
    while(this.pieces.length && t-this.pieces[0].born>lifetime)this.pieces.shift()
    for(const piece of this.pieces) {
      if(piece.asleep||piece.stuck||t<=piece.born)continue
      const {a,b,span}=piece
      a.old.copyFrom(a.p);b.old.copyFrom(b.p)
      const first=this.move(a.p,a.v),second=this.move(b.p,b.v)
      for(let i=0;i<3;i++)this.constrain(a,b,span)
      const impulse=Math.max(first,second)
      if(impulse>1.1 && t-piece.lastDrop>.115){
        piece.lastDrop=t
        landing?.(first>second?a.p:b.p,clamp(impulse/5.5,.21,1.1))
      }
      piece.roll+=(a.v.x-b.v.z)*.013
      if(a.p.y<floor+.002 && b.p.y<floor+.002 && a.v.lengthSquared()+b.v.lengthSquared()<.015)
        piece.asleep=true
    }
  }

  // Only a sleeping shaft on the crest is affected. A shaft in a gate
  // stays there, and a piece already airborne cannot be launched twice.
  wave(p: Vec2, from: number, to: number, time: number) {
    for (const piece of this.pieces) {
      if (!piece.asleep || piece.stuck) continue
      const x = (piece.a.p.x + piece.b.p.x)*.5-p.x
      const z = (piece.a.p.z + piece.b.p.z)*.5-p.z
      const r = Math.hypot(x,z)
      if (r<=from || r>to) continue
      piece.asleep = false
      piece.kicked = time
      piece.a.v.set(2.3*x/r,1.23,2.3*z/r)
      piece.b.v.set(1.36*x/r,2.02,1.36*z/r)
    }
  }

  kick(actor:Actor,p:Vec3,t:number){
    if(!actor.hp || Math.hypot(actor.vx,actor.vz)<2.3)return
    for(const piece of this.pieces){
      if(!piece.asleep || t-piece.kicked<.27)continue
      const {a,b}=piece
      const dir=b.p.subtract(a.p)
      const u=clamp(((p.x-a.p.x)*dir.x+(p.z-a.p.z)*dir.z)/Math.max(.01,dir.lengthSquared()),0,1)
      const point=V.Lerp(a.p,b.p,u)
      if(distanceSq(point,p)>.21**2 || sweep(this.maze,point,p,[],-1,.005))continue
      piece.asleep=false
      piece.kicked=t
      const impulse=new V(actor.vx*.21,.61+rng((t*60|0)^actor.id^Math.floor(piece.born*200))()*.56,actor.vz*.21)
      a.v.copyFrom(impulse).scaleInPlace(1.1-.74*u)
      b.v.copyFrom(impulse).scaleInPlace(.35+.87*u)
    }
  }

  render(b:Parts,t:number,alpha:number,eye:Vec3){
    resetSlot(b)
    for (const piece of this.pieces) {
      const age=t-piece.born
      if(age<0 || distanceSq(eye,piece.a.p)>21**2)continue
      const head=V.Lerp(piece.a.old,piece.a.p,alpha)
      const tail=V.Lerp(piece.b.old,piece.b.p,alpha)
      if(piece.stuck) {
        const ring=Math.sin(age*91)*Math.exp(-age*7)
        tail.y+=.025*ring-.014*(1-Math.exp(-age*7))
        tail.x+=.016*ring
      }
      const width=clamp((lifetime-age)*2.5,.001,1)
      const dir=head.subtract(tail).normalize()
      const apex=piece.point&&!piece.stuck?head.subtract(dir.scale(.1)):head
      // A thin broken shaft otherwise vanishes against the translucent
      // crest at ten metres. Cover a pixel while it tumbles, then settle
      // back to its true diameter. Splintered inner wood stays pale.
      const air=piece.severed?clamp(1-age/.62,0,1):0
      const pixel=Math.min(.013,Math.sqrt(distanceSq(eye,head))*.0013)
      b.timber.link(tail,apex,(.015+pixel*air)*width,piece.severed?0x894323:wood)
      if(piece.vane)nock(b,tail,dir,width,piece.owner,piece.roll)
      if(piece.point&&!piece.stuck)broadhead(b,head,dir,width,piece.roll)
      if(!piece.vane || !piece.point) {
        const snap=piece.vane?head:tail
        b.timber.link(snap,snap.add(dir.scale(piece.vane?.037:-.037)),.007*width,0xffd490)
      }
    }
  }
}
