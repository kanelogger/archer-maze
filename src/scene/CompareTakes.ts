import type { Engine } from '@babylonjs/core/Engines/engine'
import type { Reel } from '../core/Reel'
import { ReplayStage } from './ReplayStage'
import type { QualityProfile } from './Quality'
import type { SoundEngine } from '../audio/SoundEngine'

/** A second read-only view of the same recorded seconds. Both halves
 * share a lens and film clock, but actors and all consequences are
 * reconstructed independently. Never start two copies of the sound. */
export type Reference = { reel:Reel; label:'示范'|'原局' }

export function splitGeometry(w:number,h:number) {
  const vertical=w<h
  const width=vertical?w:Math.ceil(w/2)
  const height=vertical?Math.ceil(h/2):h
  return {
    x:Math.floor((w-width)*.5), y:Math.floor((h-height)*.5), width,height,
    dx:w-width, dy:h-height, vertical,
    // Keep the original vertical film gate in portrait and preserve
    // shoulder clearance on a nearly square window.
    focalRatio:vertical?.5:Math.min(1,.70*w/h),
  }
}

export class CompareTakes {
  private readonly reference:ReplayStage
  readonly canvas=document.createElement('canvas')
  private readonly ctx:CanvasRenderingContext2D
  constructor(engine:Engine,private primary:ReplayStage,private viewport:HTMLCanvasElement,
    seed:number,quality:QualityProfile,private before:Reference) {
    if(before.reel.first>primary.reel.first || before.reel.last<primary.reel.last)
      throw Error('Comparison outside recorded time')
    const ctx=this.canvas.getContext('2d',{alpha:false})
    if(!ctx)throw Error('Could not open comparison')
    this.ctx=ctx
    this.canvas.id='compare-takes'
    this.canvas.setAttribute('aria-label',before.label+'与本次同步回看')
    this.canvas.hidden=true
    this.reference=new ReplayStage(engine,before.reel,seed,quality)
    primary.setShot('pursuit',primary.reel.first)
    this.canvas.width=viewport.width
    this.canvas.height=viewport.height
  }

  get ready(){return this.reference.ready && this.primary.ready}
  get bounds(){return this.primary.reel}
  get duration(){return this.bounds.last-this.bounds.first}
  source(elapsed:number){return Math.min(this.bounds.last,this.bounds.first+Math.max(elapsed,0))}
  elapsed(tick:number){return Math.min(this.duration,Math.max(0,tick-this.bounds.first))}
  audio(sound?:SoundEngine){this.primary.audio(sound)}

  private caption(text:string,x:number,y:number,size:number,ink:string){
    const {ctx}=this
    ctx.font='600 '+size+'px system-ui, sans-serif'
    ctx.textAlign='center'
    ctx.textBaseline='middle'
    const w=Math.ceil(ctx.measureText(text).width+size*1.24)
    ctx.fillStyle='rgba(2,12,20,.78)'
    ctx.fillRect(x-w/2,y-size*.85,w,size*1.7)
    ctx.fillStyle=ink
    ctx.fillRect(x-w/2,y+size*.85,w,Math.max(1,size*.062))
    ctx.fillText(text,x,y)
  }

  render(tick:number) {
    const {canvas,ctx,reference,primary,viewport}=this
    const w=viewport.width,h=viewport.height
    if(!w||!h)return
    if(canvas.width!==w)canvas.width=w
    if(canvas.height!==h)canvas.height=h
    const {x,y,width,height,dx,dy,vertical,focalRatio}=splitGeometry(w,h)
    const focal=primary.lens.focal
    try {
      primary.lens.focal=focal*focalRatio
      Object.assign(reference.lens,primary.lens)
      // Read from the drawing buffer immediately after each draw. Waiting
      // for another animation frame would return a discarded WebGL buffer.
      reference.render(tick)
      ctx.drawImage(viewport,x,y,width,height,0,0,width,height)
      primary.render(tick)
      ctx.drawImage(viewport,x,y,width,height,dx,dy,width,height)
    } finally {
      primary.lens.focal=focal
    }
    const px=Math.max(1,Math.round(Math.min(w,h)*.00135))
    ctx.fillStyle='#142532'
    if(vertical)ctx.fillRect(0,dy-px,w,2*px)
    else ctx.fillRect(dx-px,0,2*px,h)
    const s=Math.max(11,Math.round(Math.min(w,h)*.028))
    const mid=width*.5
    const inset=Math.min(height*.18,s*5.1)
    this.caption(this.before.label,mid,inset,s,'#ffdc96')
    this.caption('本次',mid+dx,inset+dy,s,'#8ae9ea')
  }

  dispose(){
    this.reference.dispose()
    this.canvas.remove()
    this.canvas.width=this.canvas.height=1
  }
}
