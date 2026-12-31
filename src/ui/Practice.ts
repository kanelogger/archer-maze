import type { Engine } from '@babylonjs/core/Engines/engine'
import { STEP } from '../config/balance'
import type { SoundEngine } from '../audio/SoundEngine'
import type { Controls } from '../scene/Controls'
import { MatchSession } from '../scene/MatchSession'
import { holdForRematch } from '../scene/WarmArt'
import type { QualityProfile } from '../scene/Quality'
import type { PlaybackCursor, ReplayRecorder } from '../core/soloReplay'
import type { Role } from '../core/types'
import { drills, evaluateDrill, type Drill } from '../core/Drills'
import { Reel } from '../core/Reel'
import { segmentScore, type RetakePlan } from '../core/Retake'
import { CameraRoom } from './CameraRoom'
import './practice.css'

type Source = { seed:number; role:Role; recording:ReplayRecorder; id?:Drill; originalTick?:number }
type Phase='loading'|'armed'|'playing'|'paused'|'done'|'film'|'failed'
const playable=new Set(['KeyW','KeyA','KeyS','KeyD','KeyQ','ShiftLeft','ShiftRight','Space'])
const signed=(n:number)=>n>0?'+'+n:String(n)

/** Take another approach to an already played moment. The original scene
 * stays suspended. Only the rehearsal owns input, audio and the temporary
 * HUD until the original one is put back. No result or ticket API here. */
export class Practice {
  private readonly root=document.createElement('section')
  private readonly label: HTMLElement
  private readonly original=document.querySelector<HTMLElement>('#hud')!
  private readonly overlay=document.createElement('div')
  private readonly events=new AbortController()
  private readonly wasCompact=document.body.classList.contains('focus-play')
  private branch?:MatchSession
  private camera?: CameraRoom
  private cursor?:PlaybackCursor
  private phase:Phase='loading'
  private previous=0
  private prepared=false
  private closed=false
  private attempt=0
  private endLabel=''
  private loadStarted=0
  private releaseArt?:()=>void
  private get isDrill(){return !!this.source.id}
  private get back(){return this.isDrill?'返回演练':'返回原局'}

  constructor(
    private readonly engine:Engine, private readonly canvas:HTMLCanvasElement,
    private readonly controls:Controls, private readonly sound:SoundEngine,
    private readonly source:Source, private readonly plan:RetakePlan,
    private readonly quality:QualityProfile, private readonly leave:(resume:boolean)=>void,
    private readonly completed?:()=>void, art?:()=>void,
  ){
    this.releaseArt=art
    this.overlay.id='hud'
    if (source.id) this.overlay.dataset.drill=source.id
    this.original.replaceWith(this.overlay)
    this.root.id='practice'
    this.root.tabIndex=-1
    if(this.isDrill)document.body.classList.remove('focus-play')
    this.root.setAttribute('aria-label',source.id?drills[source.id].title:'片段重打')
    this.root.innerHTML='<div class="practice-ribbon"><b>片段重打</b><span></span></div><section class="practice-card" aria-live="polite"></section>'
    this.label=this.root.querySelector('.practice-card')!
    if (source.id) {
      this.root.classList.add('drill-session')
      this.root.querySelector('b')!.textContent=drills[source.id].title
      this.root.querySelector('.practice-ribbon')!.append(document.createElement('small'))
    }
    document.body.append(this.root)
    this.root.focus()
    const signal=this.events.signal
    this.root.addEventListener('click',this.click,{signal})
    window.addEventListener('keydown',this.key,{signal,capture:true})
    this.canvas.addEventListener('mousedown',this.beginOnPress,{signal,capture:true})
    window.addEventListener('resize',this.resize,{signal})
    this.reset()
  }

  private paint(phase:Phase,html=''){
    this.phase=phase
    this.endLabel=''
    this.root.dataset.phase=phase
    this.label.innerHTML=html
    this.label.hidden=!html
    this.updateClock()
  }

  private updateClock(){
    const tick=this.branch?.game.tick??this.plan.first
    const left=Math.max(0,this.plan.last-Math.max(tick,this.plan.first))*STEP
    const text=left.toFixed(1)+' s'
    if(text!==this.endLabel){
      this.endLabel=text
      this.root.querySelector('.practice-ribbon span')!.textContent=text
      this.root.style.setProperty('--remaining',String(left/((this.plan.last-this.plan.first)*STEP)))
      if(this.source.id){
        const id=this.source.id, a=this.branch?.game.actors[0]
        let goal:string=drills[id].mission
        if(this.phase==='playing'&&a){
          if(id==='crossing'){
            goal=a.claw ? (a.stepCooldown??0)>.21 && tick-this.plan.first<210 ?
              '等闪步恢复，跳起后向右折返' : '空格跳起，轻按 D + Q 折返' : '轻按 A + Q，夺取左侧的锐利之爪'
          }else if(id==='vault'&&a.charging){
            goal=a.y>1.68?'松开左键，越过光幕':'空格跳起，升至最高处再放箭'
          }else if(id==='lantern'){
            goal=a.charging?a.charge>=.65?'松开左键':'等准星变金':'观察巷尾的灯光'
          }else if(id==='wall'){
            goal=a.vz>11?'蹬墙成功，准备落地':a.y>.2?'松开方向键，等待落地':'贴近右墙，按 W 和空格'
          }else if(id==='parry'&&tick-this.plan.first>17){
            goal='按 W + Q 近身追击'
          }
        }
        this.root.querySelector('.practice-ribbon small')!.textContent=goal
      }
    }
  }

  private reset(){
    this.engine.stopRenderLoop(this.frame)
    this.camera?.dispose()
    this.camera=undefined
    if (this.isDrill && this.branch && !this.releaseArt) this.releaseArt=holdForRematch(this.engine)
    this.branch?.dispose()
    this.branch=undefined
    this.overlay.hidden=true
    this.engine.resize()
    this.attempt++
    this.loadStarted=performance.now()
    this.paint('loading',this.isDrill?'<b>正在进入演练</b>':'<b>正在复原现场</b><p>原局已暂停</p>')
    this.prepared=false
    this.cursor=this.source.recording.branch(this.source.seed,this.source.role,this.plan.first)
    this.engine.runRenderLoop(this.frame)
  }

  private load(){
    if(performance.now()-this.loadStarted>25000)throw Error('Rehearsal did not finish loading')
    const cursor=this.cursor!
    if (!this.branch) {
      // Recreate the bots, RNG streams and score from the player's own
      // inputs. Yield between slices even on the last second of a match.
      const until=performance.now()+7
      while (cursor.game.tick<this.plan.lead) {
        if(!cursor.advance())throw Error('End of recorded input')
        if ((cursor.game.tick&31)===0 && performance.now()>=until) return
      }
      this.branch=new MatchSession(this.source.seed,this.engine,this.controls,this.sound,
        true,this.source.role,cursor.game,this.quality)
      return
    }
    const take=this.branch
    if (!this.prepared) {
      if(!take.prepare(7))return
      this.releaseArt?.()
      this.releaseArt=undefined
      take.primeRetake(cursor,this.plan)
      take.reel=new Reel()
      take.reel.record(take.game)
      take.start(false)
      this.prepared=true
      return
    }
    take.warmUp()
    if(!take.ready)return
    this.sound.stop()
    this.cursor=undefined
    this.overlay.hidden=false
    this.engine.stopRenderLoop(this.frame)
    this.ready(false)
  }

  private ready(paused:boolean) {
    if(this.source.id){
      const drill=drills[this.source.id]
      this.paint(paused?'paused':'armed',
        '<b>'+(paused?'演练暂停':drill.title)+' <em>'+drill.keys+'</em></b><p>'+drill.hint+'</p>'+
        '<div><button data-try="leave">返回演练</button><button data-try="demo">看示范</button>'+
        '<button class="go" data-try="play">'+(paused?'继续演练':this.source.id==='parry'?'挥刀接手':'开始演练')+'</button></div>')
      return
    }
    const hint=this.branch!.game.actors[0].charging?'已接住弓弦，按住左键瞄准，松手发射。':'移动、跳跃、闪步或攻击即可接手。'
    this.paint(paused?'paused':'armed',
      '<b>'+(paused?'重打暂停':'这一次，换个打法')+'</b><p>'+hint+' 只重打已发生的片段，原局不变。</p>'+
      '<div><button data-try="leave">返回原局</button><button class="go" data-try="play">'+(paused?'继续重打':'开始重打')+' <kbd>↵</kbd></button></div>')
  }

  private play(){
    if(this.phase!=='armed' && this.phase!=='paused')return
    this.paint('playing')
    this.root.focus()
    this.branch!.start()
    if(this.branch!.game.actors[0].charging)this.controls.reacquireDraw()
    this.previous=performance.now()
    this.engine.runRenderLoop(this.frame)
  }

  interrupt(){
    if(this.phase!=='playing')return
    this.engine.stopRenderLoop(this.frame)
    this.branch!.stop()
    this.ready(true)
  }

  private finish(){
    const {source,first,last}=this.plan
    if(this.source.id){
      const result=evaluateDrill(this.source.id,this.branch!.reel!,first)
      if (result.completed) this.completed?.()
      this.paint('done','<small>'+drills[this.source.id].title+'　·　第 '+this.attempt+' 次尝试</small><b>'+
        (result.completed?'演练成功':'再试一次')+'</b><p>'+result.summary+'</p>'+
        '<div><button data-try="leave">返回演练</button>'+
        '<button data-try="watch">回看本次 <kbd>P</kbd></button><button data-try="compare">示范对照 <kbd>C</kbd></button>'+
        '<button class="go" data-try="again">重新演练 <kbd>R</kbd></button></div>')
      return
    }
    const original=source.get(first).actors[0]
    const results=[segmentScore(original,source.get(last).actors[0]),segmentScore(original,this.branch!.game.actors[0])]
    const values=results.map((v,i)=>
      '<tr><th>'+(i?'本次':'原局')+'</th><td>'+signed(v.xp)+'</td><td>'+v.kills+'</td><td>'+v.deaths+'</td><td>'+v.hp+'</td></tr>').join('')
    this.paint('done','<small>第 '+this.attempt+' 次重打　·　'+((last-first)*STEP).toFixed(1)+' 秒</small>'+
      '<b>同一刻，两种结果</b><table><thead><tr><th>片段</th><th>经验变化</th><th>击杀</th><th>阵亡</th><th>剩余生命</th></tr></thead><tbody>'+values+
      '</tbody></table><div><button data-try="leave">返回原局</button><button data-try="watch">回看本次 <kbd>P</kbd></button><button data-try="compare">原局对照 <kbd>C</kbd></button>'+
      '<button class="go" data-try="again">再试一次 <kbd>R</kbd></button></div>')
  }

  private frame=()=>{
    if(this.closed)return
    try{
      if(this.phase==='loading')return this.load()
      if(this.phase!=='playing')return
      const now=performance.now(),take=this.branch!
      take.frame(Math.min(.1,(now-this.previous)/1000),this.plan.last)
      this.previous=now
      this.updateClock()
      if(take.game.tick>=this.plan.last){
        this.engine.stopRenderLoop(this.frame)
        take.stop()
        this.finish()
      }
    }catch(error){
      console.error(error)
      this.releaseArt?.()
      this.releaseArt=undefined
      this.engine.stopRenderLoop(this.frame)
      this.controls.stop()
      this.sound.stop()
      this.paint('failed','<b>无法复原这段画面</b><p>请返回后再试。</p><button class="go" data-try="leave">'+this.back+'</button>')
    }
  }

  private film(compare=false){
    if(this.phase!=='done'||!this.branch?.reel)return
    this.paint('film')
    this.camera=new CameraRoom(this.engine,this.canvas,this.sound,this.branch.reel,this.source.seed,()=>{
      this.camera=undefined
      this.branch!.render(0,1)
      this.finish()
    },this.quality,undefined,false,{reel:this.plan.source,label:this.isDrill?'示范':'原局'},compare)
  }

  private demo(){
    if(!this.isDrill || !this.branch || (this.phase!=='armed'&&this.phase!=='paused'))return
    const paused=this.phase==='paused'
    this.paint('film')
    this.camera=new CameraRoom(this.engine,this.canvas,this.sound,this.plan.source,this.source.seed,()=>{
      this.camera=undefined
      this.branch!.render(0,1)
      this.ready(paused)
      this.root.focus()
    },this.quality,undefined,true)
  }

  private beginOnPress=(e:MouseEvent)=>{
    if(e.button===0||e.button===2)this.play()
  }

  private key=(e:KeyboardEvent)=>{
    if(this.phase==='film'||e.repeat||e.ctrlKey||e.altKey||e.metaKey)return
    if(e.code==='Escape'){
      e.preventDefault()
      e.stopImmediatePropagation()
      if(this.phase==='playing')this.interrupt()
      else this.close(false)
      return
    }
    if(e.code==='KeyR'&&this.phase!=='loading'&&this.phase!=='failed'){
      e.preventDefault()
      this.reset()
      return
    }
    if((e.code==='KeyP'||e.code==='KeyC') && this.phase==='done'){
      e.preventDefault()
      e.stopImmediatePropagation()
      this.film(e.code==='KeyC')
      return
    }
    if(this.phase!=='armed' && this.phase!=='paused')return
    if ((e.code==='Space' || e.code==='Enter') && e.target instanceof HTMLButtonElement) return
    if(e.code==='Enter'){
      e.preventDefault()
      this.play()
    }else if(playable.has(e.code))this.play()
  }

  private click=(e:MouseEvent)=>{
    const command=(e.target as Element).closest('button')?.dataset.try
    if(command==='play'){
      const parry=this.phase==='armed'&&this.source.id==='parry'
      this.play()
      if(parry)this.controls.tap()
    }
    else if(command==='leave')this.close(true)
    else if(command==='again')this.reset()
    else if(command==='watch')this.film()
    else if(command==='compare')this.film(true)
    else if(command==='demo')this.demo()
  }

  private resize=()=>{
    if(this.phase==='film')return
    this.engine.resize()
    if(this.branch?.ready&&this.phase!=='playing')this.branch.render(0,1)
  }

  private close(resume:boolean){
    this.dispose()
    this.leave(resume)
  }

  dispose(){
    if(this.closed)return
    this.closed=true
    this.releaseArt?.()
    this.releaseArt=undefined
    this.events.abort()
    this.engine.stopRenderLoop(this.frame)
    this.camera?.dispose()
    this.branch?.dispose()
    this.root.remove()
    this.overlay.replaceWith(this.original)
    document.body.classList.toggle('focus-play',this.wasCompact)
  }

  debug(){
    return {phase:this.phase,first:this.plan.first,last:this.plan.last,tick:this.branch?.game.tick,
      sourceTick:this.source.originalTick,drill:this.source.id,attempt:this.attempt,scenes:this.engine.scenes.length}
  }
}
