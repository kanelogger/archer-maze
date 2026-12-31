import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import type { Engine } from '@babylonjs/core/Engines/engine'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Scene } from '@babylonjs/core/scene'
import { STEP } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq } from '../core/math'
import { keyInterval, type Reel, type Still, type TrackedFlight } from '../core/Reel'
import { WorldScene } from './WorldScene'
import { QUALITY_PROFILES, type QualityProfile } from './Quality'
import { Presentation } from './Presentation'
import type { GameEvent } from '../core/types'
import type { SoundEngine } from '../audio/SoundEngine'

import { portrait, orbit, type Shot, type Lens } from './PhotographicLens'
import { ReelCut, track, shaftCentre, type Range } from './ReelCut'
export { portrait, orbit, type Shot, type Lens } from './PhotographicLens'

// The recorded arrays are read-only for the renderer. Never put a
// reference into the running simulation or advance this world's AI.
class Negative extends GameSimulation {
  private alert=0
  override botAlert(id: number) {
    return !!(this.alert & (1<<id))
  }
  project(frame: Still) {
    this.tick=frame.tick
    this.alert=frame.alert
    for(const a of frame.actors) Object.assign(this.actors[a.id],a)
    this.orbs.length=this.crystals.length=this.arrows.length=this.events.length=0
    this.orbs.push(...frame.orbs)
    this.crystals.push(...frame.crystals)
    this.arrows.push(...frame.arrows)
    this.events.push(...frame.events)
    this.chimes.last.set(frame.bells)
  }
}

export class ReplayStage {
  private readonly scene: Scene
  private readonly camera: FreeCamera
  private readonly model: Negative
  private readonly world: WorldScene
  private readonly pose: Presentation
  private frame=-1
  private previousTime=-1
  private edit?:ReelCut
  private waiting:{event:GameEvent;at:number;surface?:ReturnType<WorldScene['event']>}[]=[]
  get bounds():Range{
    if(this.edit)return this.edit
    if(this.lens.shot==='arrow'&&this.flight)
      return {first:this.flight.first,last:Math.min(this.flight.last+7,this.reel.last)}
    return this.reel
  }
  get duration(){return this.edit?.duration??this.bounds.last-this.bounds.first}
  source(clock:number){return this.edit?.source(clock)??this.bounds.first+clamp(clock,0,this.duration)}
  elapsed(tick:number){return this.edit?.elapsed(tick)??tick-this.bounds.first}
  get focal(){return 12/Math.tan(this.camera.fov/2)}
  manual(){
    if(this.edit) {
      this.lens.shot='pursuit'
      this.edit=undefined
    }
    return this.lens
  }

  flight?: TrackedFlight
  lens: Lens
  private target=new Vector3()
  private sound?: SoundEngine

  constructor(engine: Engine, public reel:Reel, seed:number, quality: QualityProfile = QUALITY_PROFILES.high) {
    this.scene=new Scene(engine)
    this.scene.detachControl()
    try {
      this.camera=new FreeCamera('replay',Vector3.Zero(),this.scene)
      this.camera.inputs.clear()
      this.camera.minZ=.042
      this.camera.maxZ=220
      this.scene.activeCamera=this.camera
      const actors=reel.get(reel.last).actors,p=actors[0]
      this.model=new Negative(seed,false,p.role)
      this.pose=new Presentation(this.model.actors)
      this.world=new WorldScene(this.scene,this.model,seed,false,true,quality)
      this.lens=portrait(this.model.maze,p,false,actors)
      this.flight=reel.lastFlight()
    } catch (error) {
      this.scene.dispose()
      throw error
    }
  }

  get ready() { return !this.scene.isLoading && this.scene.meshes.every(m=>!m.isEnabled()||m.isReady(true)) }

  mount(reel:Reel) {
    this.reel=reel
    this.flight=reel.lastFlight()
    this.frame=-1
  }

  audio(sound?:SoundEngine) {
    this.sound?.stop()
    this.sound=sound
    this.waiting.length=0
    sound?.start(this.model)
    if (sound && this.lens.shot==='arrow' && this.frame===this.flight?.first){
      const shot=this.model.events.find(e=>!e.actor&&e.type==='shot')
      if(shot)sound.play(shot,this.model.actors[0])
    }
  }

  setShot(shot:Shot, at:number) {
    this.edit=shot==='story'?new ReelCut(this.reel,this.model.maze,Math.round(at)):undefined
    if(this.edit){
      this.lens={...this.lens,shot}
      return this.edit.first
    }
    const f=this.flight
    if(shot==='arrow' && f){
      const a=this.reel.get(f.first).arrows.find(a=>a.id===f.id)!
      const yaw=Math.atan2(a.velocity.x,a.velocity.z)
      this.lens={shot,yaw:yaw-.76,tilt:.158,radius:1.77,focal:38,lift:0}
      const other={...this.lens,yaw:yaw+.76}
      if(distanceSq(orbit(this.model.maze,a,other),a)>distanceSq(orbit(this.model.maze,a,this.lens),a)+.1)
        this.lens=other
      return f.first
    }
    const actors=this.reel.get(Math.round(at)).actors
    this.lens=portrait(this.model.maze,actors[0],shot==='portrait',actors)
    return at
  }

  private advance(t:number) {
    if(this.frame<0 || t<this.frame || t-this.frame>8) {
      const lead=this.reel.leadIn(t)
      this.frame=Math.min(t,Math.ceil(lead/keyInterval)*keyInterval)
      this.model.project(this.reel.get(this.frame))
      this.pose.save()
      this.world.resetFilm(this.reel.get(this.frame))
      this.previousTime=-1
      this.waiting.length=0
      for (const e of this.model.events) this.world.event(e)
      this.world.step()
    }
    while (this.frame<t) {
      this.pose.save()
      this.model.project(this.reel.get(++this.frame))
      if (this.sound && this.frame>=t-2) this.sound.update(this.model)
      for (const e of this.model.events) {
        const surface=this.world.event(e)
        if (this.sound && this.frame>=t-2) {
          if(e.arrival===undefined)this.sound.play(e,this.model.actors[0],surface)
          else this.waiting.push({event:e,at:this.frame-1+e.arrival,surface})
        }
      }
      this.world.step(this.frame>=t-2 ? this.sound : undefined)
    }
    this.sound?.draw(this.model.actors[0].charging)
  }

  render(at:number) {
    const t=clamp(at,this.reel.first,this.reel.last)
    const tick=Math.ceil(t), alpha=1+t-tick
    if(t<this.previousTime)this.frame=-1
    this.advance(tick)
    const pose=this.pose.sample(alpha), p=pose[0]
    let lens=this.lens
    const height=p.height*(p.hp?.58:.31)
    this.target.set(p.x,p.y+clamp(height+lens.lift,.22,3.18),p.z)
    let shaft
    if(this.edit){
      const view=this.edit.camera(t,p)
      const {focus}=view
      this.target.copyFromFloats(focus.x,focus.y,focus.z)
      lens=this.lens=view.lens
      shaft=view.shaft
    }else if(lens.shot==='arrow' && this.flight) {
      const arrow=track(this.reel,this.model.maze,this.flight,t)
      if(arrow){
        const focus=shaftCentre(this.model.maze,arrow.a,lens.lift)
        this.target.copyFromFloats(focus.x,focus.y,focus.z)
        if(arrow.moving)shaft=arrow.a
      }
    }
    if(this.sound){
      this.sound.trackShaft(shaft,shaft?.velocity)
      let n=0
      for(const contact of this.waiting){
        if(t>=contact.at)this.sound.play(contact.event,this.model.actors[0],contact.surface)
        else this.waiting[n++]=contact
      }
      this.waiting.length=n
    }
    this.world.follow(shaft)
    const eye=orbit(this.model.maze,this.target,lens)
    const camera=this.camera
    camera.position.set(eye.x,eye.y,eye.z)
    if(Vector3.DistanceSquared(camera.position,this.target)<.01)camera.position.y+=.18
    camera.setTarget(this.target)
    // Vertical FOV for a 24 mm film gate. A narrow lens compresses space
    // optically; no post effects or screen-space blur.
    const clearance=Vector3.Distance(camera.position,this.target)
    const actual=this.edit?lens.focal*clamp(clearance/lens.radius,.52,1):lens.focal
    camera.fov=2*Math.atan(12/actual)
    const delta=this.previousTime<0?0:Math.max(0,(t-this.previousTime)*STEP)
    this.previousTime=t
    // Always request the actual model, including when looking back at
    // the archer. The gameplay view weapon belongs to the live camera.
    this.world.render(delta,8,pose,alpha,0)
    this.scene.render()
  }

  dispose() {
    this.audio()
    this.scene.dispose()
  }
}
