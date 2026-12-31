import { Constants } from '@babylonjs/core/Engines/constants'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture'
import type { Scene } from '@babylonjs/core/scene'
import type { SoundEngine } from '../audio/SoundEngine'
import type { GameSimulation } from '../core/GameSimulation'
import { windAt } from '../core/Weather'
import type { Lighting } from './Lighting'
import { cols,rows,Standard,type Slit } from './Standard'

const w=128,h=256,sites=12

// Persistent one-channel cut masks live in cloth coordinates, never in
// screen space. Embroidery, linen, the mirror and the moon shadow share
// the same atlas slot, so a cut removes every layer at the same instant.
export function traceSlit(out:Uint8Array,slot:number,s:Slit) {
  const midX=s.u*w,midY=s.v*h
  const dx=Math.sin(s.tilt),dy=Math.cos(s.tilt)
  const halfX=Math.ceil(147*(s.span*Math.abs(dx)+.046))
  const halfY=Math.ceil(147*(s.span*Math.abs(dy)+.046))
  for(let y=Math.max(0,Math.floor(midY-halfY));y<Math.min(h,midY+halfY);y++){
    for(let x=Math.max(0,Math.floor(midX-halfX));x<Math.min(w,midX+halfX);x++){
      const u=(x+.5-midX)*.89/w,v=(y+.5-midY)*1.84/h
      const down=(u*dx+v*dy)/s.span
      if(Math.abs(down)>=1)continue
      // Follow occasional warp threads several millimetres past the
      // cut. An isolated fibre catches the light in the opened seam.
      const tooth=Math.sin((x*7.1+y)*1.93)
      const fray=.004*Math.sin(down*14+s.sign)+.003*tooth
      const width=s.radius*(1-down*down)*(.95+.32*Math.sin(down*7.5))
      const signed=width-Math.abs(u*dy-v*dx+fray)
      const yarn=tooth>.936 && Math.abs(down)>.38
      const value=Math.min(yarn?107:255,Math.round(137+signed*10900))
      const i=((slot>>2)*h+y)*w*4+(slot%4)*w+x
      if(out[i]<value)out[i]=value
    }
  }
}

/** One small, filtered grid drives every flag, inscription and lunar
 * occluder. The larger tear atlas only uploads on a new cut or a seek. */
export class Banners {
  readonly cloth:Standard[]
  private positions=new Uint8Array(cols*2*rows*sites*4)
  private atlas=new Uint8Array(w*h*sites)
  private grid:RawTexture
  private holes:RawTexture
  private painted=new Uint8Array(sites)
  private dirty=false

  constructor(scene:Scene,private game:GameSimulation,light:Lighting) {
    this.cloth=game.chimes.plates.map(g=>new Standard(g))
    if(this.cloth.length>sites)throw Error('Too many standards')
    this.grid=RawTexture.CreateRGBATexture(this.positions,cols*2,rows*sites,scene,false,false,Texture.BILINEAR_SAMPLINGMODE)
    this.holes=RawTexture.CreateRTexture(this.atlas,w*4,h*3,scene,false,false,
      Texture.BILINEAR_SAMPLINGMODE,Constants.TEXTURETYPE_UNSIGNED_BYTE)
    this.grid.name='standard displacements'
    this.holes.name='cut threads'
    for(const tex of [this.grid,this.holes])tex.wrapU=tex.wrapV=Texture.CLAMP_ADDRESSMODE
    light.bindStandards(this.grid,this.holes)
  }

  capture() {return this.cloth.map(flag=>flag.capture())}
  resetFilm(saved?:ReturnType<Banners['capture']>) {
    if(this.painted.some(Boolean)){
      this.atlas.fill(0)
      this.dirty=true
    }
    this.painted.fill(0)
    this.cloth.forEach((flag,i)=>flag.reset(saved?.[i]))
  }

  step(rain:number,sound?:SoundEngine) {
    const {time,actors,events}=this.game
    const wind=windAt(time)
    for(const flag of this.cloth){
      for(const actor of actors)flag.windFrom(actor)
      for(const e of events) {
        if(e.type==='chime')flag.toll(e)
        if(e.type!=='impact'&&e.type!=='slash')continue
        const hit=e.type==='impact'?flag.pierce(e,time):flag.slice(e,actors[e.actor],time)
        if(hit) {
          const split=flag.tears[flag.tears.length-1]
          sound?.rend(hit,split.span,Math.max(0,split.born-time))
        }
      }
      flag.integrate(time,wind.x,wind.z,rain)
    }
  }

  render(time:number,alpha:number) {
    for(let i=0;i<this.cloth.length;i++){
      const flag=this.cloth[i]
      flag.pack(this.positions,i,alpha)
      while(this.painted[i]<flag.tears.length){
        const cut=flag.tears[this.painted[i]]
        if(time<cut.born)break
        traceSlit(this.atlas,i,cut)
        this.painted[i]++
        this.dirty=true
      }
    }
    this.grid.update(this.positions)
    if(this.dirty) {
      this.holes.update(this.atlas)
      this.dirty=false
    }
  }
}
