import type { Engine } from '@babylonjs/core/Engines/engine'
import type { SoundEngine } from '../audio/SoundEngine'
import { STEP } from '../config/balance'
import { clamp } from '../core/math'
import type { Reel } from '../core/Reel'
import { retakePlan, type RetakePlan } from '../core/Retake'
import { ReplayStage, type Shot } from '../scene/ReplayStage'
import { CompareTakes, type Reference } from '../scene/CompareTakes'
import { QUALITY_PROFILES, type QualityProfile } from '../scene/Quality'
import './camera-room.css'

const glyph = (path: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${path}</svg>`
const icons = {
  camera: glyph('<path d="M3 6.7h4l1.8-3h6.4l1.8 3h4q1 0 1 1v11q0 1-1 1H3q-1 0-1-1v-11q0-1 1-1Z"/><circle cx="12" cy="13" r="4"/>'),
  movie: glyph('<rect x="2" y="5" width="14" height="14" rx="2"/><path d="M16 10l6-4v12l-6-4Z"/>'),
  play: glyph('<path d="M7 4l13 8-13 8Z" fill="currentColor"/>'),
  stop: glyph('<path d="M6 4h3v16H6zm9 0h3v16h-3z" fill="currentColor"/>'),
  exit: glyph('<path d="m18 6-12 12M6 6l12 12"/>'),
  back: glyph('<path d="M4 5v14m15-14L7 12l12 7z"/>'),
  focus: glyph('<path d="M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5"/><circle cx="12" cy="12" r="3"/>'),
}

function save(file: Blob, name: string) {
  const url=URL.createObjectURL(file)
  const a=document.createElement('a')
  a.href=url
  a.download=name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}

// This room owns a second presentation scene, without a HUD, input
// controller, active AI or score. Leaving it resumes the untouched match.
export class CameraRoom {
  private root=document.createElement('section')
  private readonly recent: Reel
  private stage?: ReplayStage
  private pair?: CompareTakes
  private startTogether=false
  private get player(){return this.pair??this.stage!}
  private get image(){return this.pair?.canvas??this.canvas}
  private events=new AbortController()
  private rail: HTMLInputElement
  private stamp: HTMLElement
  private info: HTMLElement
  private hint: HTMLElement
  private go: HTMLButtonElement
  private speed: HTMLButtonElement
  private clip: HTMLButtonElement
  private retake: HTMLButtonElement
  private recorder?: MediaRecorder
  private encoding?: AbortController
  private priorScale?: number
  private recording=false
  private playing=false
  private end:number
  private rate=.5
  private t:number
  private drag?:{id:number;x:number;y:number}
  private dirty=true
  private last=0
  private entry=0
  private stable=0
  private hintTimer?:number
  private mount:number
  private priorFocus = document.activeElement

  constructor(private engine: Engine,private canvas: HTMLCanvasElement,private sound:SoundEngine,
    private reel:Reel,private seed:number,private exit:(resume:boolean)=>void,
    private quality: QualityProfile = QUALITY_PROFILES.high,
    private retry?: (plan:RetakePlan)=>void, private demonstration = false,
    private reference?:Reference,startTogether=false) {
    this.startTogether=startTogether
    this.recent=reel
    this.t=this.end=reel.last
    const root=this.root
    root.id='camera-room'
    root.tabIndex=-1
    root.setAttribute('aria-label','回看与摄影')
    root.innerHTML=`
      <div class="camera-wait" role="status">正在载入回看画面</div>
      <header>
        <div class="camera-title">${icons.focus}<b>回看摄影</b><small></small></div>
        <div class="camera-tools">
          <button type="button" data-cam="best" hidden>本局高光</button>
          <button type="button" data-cam="retake" aria-keyshortcuts="R" hidden><span>重打片段</span><kbd>R</kbd></button>
          <button type="button" data-cam="movie">${icons.movie}<span>导出片段</span></button>
          <button type="button" data-cam="take">${icons.camera}<span>保存照片</span></button>
          <button type="button" data-cam="close" aria-label="回到对局">${icons.exit}</button>
        </div>
      </header>
      <div class="camera-tray">
        <div class="cam-top">
          <div class="camera-presets" role="group" aria-label="机位">
            <button type="button" data-cam="pursuit">跟拍</button>
            <button type="button" data-cam="portrait">人像</button>
            <button type="button" data-cam="arrow">追箭</button>
            <button type="button" data-cam="story">自动运镜</button>
            <button type="button" data-cam="pair" aria-keyshortcuts="C" hidden>同步对照</button>
          </div>
          <div class="cam-hints">拖动环绕　滚轮变焦　Q / E 升降　H 隐藏</div>
        </div>
        <div class="cam-transport">
          <button type="button" data-cam="back" aria-label="回到开头">${icons.back}</button>
          <button type="button" data-cam="play" aria-label="播放">${icons.play}</button>
          <button type="button" data-cam="speed">0.5×</button>
          <div class="cam-rail">
            <input type="range" min="${reel.first}" max="${reel.last}" step="1" value="${reel.last}" aria-label="回看时间">
            <div class="cam-interval" aria-hidden="true" hidden></div>
            <div class="cam-marks"></div>
          </div>
          <output></output>
        </div>
      </div>
      <div role="status" class="cam-toast" hidden></div>
    `
    this.rail=root.querySelector('input')!
    this.stamp=root.querySelector('output')!
    this.info=root.querySelector('small')!
    this.hint=root.querySelector('.cam-toast')!
    this.go=root.querySelector('[data-cam=play]')!
    this.speed=root.querySelector('[data-cam=speed]')!
    this.clip=root.querySelector('[data-cam=movie]')!
    this.retake=root.querySelector('[data-cam=retake]')!
    this.timeline()
    const options={signal:this.events.signal}
    document.body.append(root)
    document.body.classList.add('photographing')
    root.focus()
    window.addEventListener('keydown',this.key,options)
    window.addEventListener('resize',this.resize,options)
    window.addEventListener('blur',this.halt,options)
    root.addEventListener('click',this.click,options)
    root.addEventListener('pointerdown',this.press,options)
    root.addEventListener('pointermove',this.move,options)
    root.addEventListener('pointerup',this.release,options)
    root.addEventListener('pointercancel',this.release,options)
    root.addEventListener('wheel',this.wheel,{...options,passive:false})
    root.addEventListener('contextmenu',e=>e.preventDefault(),options)
    this.rail.addEventListener('input',()=>this.seek(this.rail.valueAsNumber),options)
    this.mount=requestAnimationFrame(()=>{
      try {
        this.stage=new ReplayStage(this.engine,this.reel,seed,this.quality)
        this.engine.resize()
        this.entry=performance.now()
        this.engine.runRenderLoop(this.frame)
      }catch(e){this.fail(e)}
    })
  }

  private timeline() {
    const {root,reel,recent}=this
    const toggle=root.querySelector<HTMLButtonElement>('[data-cam=best]')!
    toggle.hidden=!recent.best||!!this.pair
    const pair=root.querySelector<HTMLButtonElement>('[data-cam=pair]')!
    pair.hidden=!this.reference || this.reel!==this.recent
    pair.textContent=this.pair?'退出对照':this.reference?.label==='示范'?'示范对照':'原局对照'
    pair.ariaPressed=String(!!this.pair)
    root.classList.toggle('paired',!!this.pair)
    toggle.textContent=reel===recent?'本局高光':'最近片段'
    root.querySelector<HTMLElement>('.camera-title b')!.textContent=
      this.pair?'同步对照':this.demonstration?'动作示范':reel===recent?'回看摄影':recent.best!.mark.label
    root.querySelector<HTMLButtonElement>('[data-cam=arrow]')!.hidden=!!this.pair || !reel.lastFlight()
    root.querySelector<HTMLButtonElement>('[data-cam=story]')!.hidden=!!this.pair || reel.last-reel.first<8
    this.rail.min=String(reel.first)
    this.rail.max=String(reel.last)
    this.rail.value=String(this.t)
    this.clip.hidden=(!this.canPrint && (!this.canvas.captureStream || typeof MediaRecorder==='undefined')) || reel.last-reel.first<8
    this.rail.disabled=this.go.disabled=this.speed.disabled=reel.first===reel.last
    this.retake.hidden=!this.retry || reel.last-reel.first<30
    const marks=root.querySelector('.cam-marks')!
    marks.replaceChildren()
    for (const {tick,label} of reel.notes()){
      const mark=document.createElement('button')
      mark.dataset.cam='event'
      mark.dataset.tick=String(tick)
      mark.style.left=100*(tick-reel.first)/Math.max(1,reel.last-reel.first)+'%'
      mark.dataset.info=label+' · '+this.timeCaption(tick)
      mark.ariaLabel=mark.dataset.info
      mark.dataset.moment=label
      if(tick-reel.first<.14*(reel.last-reel.first))mark.classList.add('first')
      if(reel.last-tick<.14*(reel.last-reel.first))mark.classList.add('last')
      marks.append(mark)
    }
  }

  private compare() {
    if(!this.stage||!this.reference||this.recent!==this.reel||this.recording)return
    this.halt()
    if(this.pair){
      this.pair.dispose()
      this.pair=undefined
      this.timeline()
      this.dirty=true
      return
    }
    try{
      this.pair=new CompareTakes(this.engine,this.stage,this.canvas,this.seed,this.quality,this.reference)
      this.root.before(this.pair.canvas)
      this.timeline()
      this.root.classList.remove('ready')
      const wait=this.root.querySelector<HTMLElement>('.camera-wait')!
      wait.textContent='正在对齐两个片段'
      wait.hidden=false
      this.rate=.5
      this.speed.textContent='0.5×'
      this.entry=performance.now()
      this.stable=0
      this.t=this.reel.first
      this.dirty=true
    }catch(error){
      this.leavePair(error)
    }
  }

  private leavePair(error:unknown) {
    console.warn('Could not combine the two views',error)
    this.pair?.dispose()
    this.pair=undefined
    this.root.querySelector<HTMLElement>('.camera-wait')!.hidden=true
    this.root.classList.add('ready')
    this.stable=4
    this.timeline()
    this.dirty=true
    this.notice('双画面不可用，已返回单画面')
  }

  private flip(){
    const {best}=this.recent
    if(!best || !this.stage || this.pair)return
    this.halt()
    const take=this.reel===this.recent
    this.reel=take?best.reel:this.recent
    this.stage.mount(this.reel)
    this.t=take?best.mark.tick:this.reel.last
    this.timeline()
    this.preset(take?'story':'pursuit')
  }

  private fail(error:unknown) {
    console.error(error)
    this.engine.stopRenderLoop(this.frame)
    const wait=this.root.querySelector<HTMLElement>('.camera-wait')!
    wait.textContent='回看画面载入失败，按 Esc 返回对局'
    wait.hidden=false
  }

  private timeCaption(t:number) {
    const offset=(t-this.reel.last)*STEP
    return Math.abs(offset)<.005?'此刻':offset.toFixed(2)+' s'
  }

  private notice(text:string) {
    window.clearTimeout(this.hintTimer)
    this.hint.textContent=text
    this.hint.hidden=false
    this.hintTimer=window.setTimeout(()=>this.hint.hidden=true,2200)
  }

  private frame=()=>{
    if(!this.stage||this.encoding)return
    try{
      const now=performance.now()
      if (this.playing) {
        const dt=Math.min(.08,(now-this.last)*.001)*this.rate/STEP
        this.t=this.player.source(this.player.elapsed(this.t)+dt)
        this.dirty=true
      }
      this.last=now
      if(!this.dirty && this.stable>=4) return
      this.player.render(this.t)
      this.dirty=false
      if(this.stable<4){
        this.stable=this.player.ready ? this.stable+1 : 0
        if(now-this.entry>12000&&!this.stable)throw Error('Camera scene not ready')
        if(this.stable===4){
          this.root.querySelector<HTMLElement>('.camera-wait')!.hidden=true
          this.root.classList.add('ready')
          if(this.startTogether) {
            this.startTogether=false
            this.compare()
            return
          }
          if(this.pair) {
            this.pair.canvas.hidden=false
            this.start(true)
          }else if (this.demonstration) this.start(true)
        }
      }
      this.readouts()
      if(this.playing&&this.t>=this.end) this.halt()
    } catch(e) {
      this.halt()
      if(this.pair)this.leavePair(e)
      else this.fail(e)
    }
  }

  private readouts() {
    const lens=this.stage!.lens
    if (!this.retake.hidden) {
      const plan=retakePlan(this.reel,this.t)
      this.retake.disabled=!plan
      const title=plan ? '重打 ' + ((plan.last-plan.first)*STEP).toFixed(1) + ' 秒' : '重打片段'
      const caption=this.retake.querySelector('span')!
      if(caption.textContent!==title)caption.textContent=title
      this.retake.title=plan?'从'+this.timeCaption(plan.first)+'接手到片段结束，原局与排名不变（R）':'片段太短'
      const interval=this.root.querySelector<HTMLElement>('.cam-interval')!
      interval.hidden=!plan || this.playing || this.recording
      if(plan && !interval.hidden){
        const fraction=(plan.first-this.reel.first)/Math.max(1,this.reel.last-this.reel.first)
        interval.style.setProperty('--segment',100*fraction+'%')
      }
    }
    this.info.textContent=Math.round(this.stage!.focal)+' mm'
    this.stamp.textContent=this.timeCaption(this.t)
    this.rail.value=String(this.t)
    this.rail.style.setProperty('--progress',100*(this.t-this.reel.first)/Math.max(1,this.reel.last-this.reel.first)+'%')
    for(const b of this.root.querySelectorAll<HTMLButtonElement>('.camera-presets button:not([data-cam=pair])'))
      b.ariaPressed=String(b.dataset.cam===lens.shot)
  }

  private seek(t:number) {
    if (!this.stage||this.recording) return
    this.halt()
    this.t=clamp(t,this.reel.first,this.reel.last)
    const {first,last}=this.player.bounds
    if(this.t<first || this.t>last)
      this.stage.setShot('pursuit',this.t)
    this.dirty=true
  }

  private preset(shot:Shot) {
    if(this.pair&&(shot==='story'||shot==='arrow'))return
    const stage=this.stage!
    this.halt()
    this.t=stage.setShot(shot,this.t)
    if(shot==='story')this.rate=1
    else if(shot==='arrow')this.rate=.125
    else if (this.rate<.25)this.rate=.5
    this.speed.textContent=this.rate+'×'
    this.dirty=true
    if(shot==='story')this.start(true)
  }

  private start(fromBeginning=false) {
    const stage=this.player
    if(this.t===this.reel.first && this.reel.first===this.reel.last)return
    this.end=stage.bounds.last
    if(fromBeginning||this.t>=this.end)this.t=stage.bounds.first
    stage.render(this.t)
    stage.audio(this.sound)
    this.playing=true
    this.last=performance.now()
    this.go.innerHTML=icons.stop
    this.go.ariaLabel='暂停回看'
    this.dirty=true
  }

  private halt=()=>{
    if(this.playing)this.stage?.audio()
    this.playing=false
    this.dirty=true
    this.go.innerHTML=icons.play
    this.go.ariaLabel='播放'
    if(this.recorder?.state==='recording') this.recorder.stop()
  }

  private async take() {
    const stage=this.player
    this.halt()
    const scaling=this.engine.getHardwareScalingLevel()
    this.engine.setHardwareScalingLevel(1)
    const w=this.engine.getRenderWidth(),h=this.engine.getRenderHeight()
    const scale=Math.min(3840,this.engine.getCaps().maxTextureSize,this.engine.getCaps().maxRenderTextureSize)/Math.max(w,h)
    const name=this.name('png')
    // Render a fresh full-resolution frame, even on a small monitor. Ask
    // the browser to copy it synchronously before restoring the swapchain.
    const copy=new Promise<Blob|null>((resolve,reject)=>{
      try{
        this.engine.setSize(Math.round(w*scale),Math.round(h*scale))
        stage.render(this.t)
        this.image.toBlob(resolve,'image/png')
      }catch(e){reject(e)}
      finally{
        this.engine.setHardwareScalingLevel(scaling)
        this.engine.resize()
        stage.render(this.t)
        this.dirty=true
      }
    })
    try{
      const file=await copy
      if(!file)throw Error('Empty photo')
      save(file,name)
      this.notice('已导出纯画面 PNG')
    }catch{this.notice('保存失败，请使用浏览器截图')}
  }

  private name(ext:string){return 'ArcherMaze-'+this.seed+'-'+Math.round(this.t)+(this.pair?'-pair':'')+'.'+ext}

  private get canPrint(){
    return typeof VideoEncoder!=='undefined' && typeof AudioEncoder!=='undefined' &&
      typeof OfflineAudioContext!=='undefined' && !!OfflineAudioContext.prototype.suspend
  }

  private restoreSize() {
    if (this.priorScale===undefined) return
    const scale=this.priorScale
    this.priorScale=undefined
    this.engine.setHardwareScalingLevel(scale)
    this.engine.resize()
  }

  private async film() {
    if (this.encoding) {this.encoding.abort();return}
    if (this.recording) {this.halt();return}
    this.halt()
    if (!this.canPrint) return this.liveClip()
    const job=this.encoding=new AbortController()
    const stage=this.player, label=this.clip.querySelector('span')!
    this.priorScale=this.engine.getHardwareScalingLevel()
    this.engine.setHardwareScalingLevel(1)
    this.engine.resize()
    const w=this.engine.getRenderWidth(),h=this.engine.getRenderHeight()
    const factor=1920/Math.max(w,h)
    const width=2*Math.round(w*factor/2),height=2*Math.round(h*factor/2)
    const position=this.t
    this.recording=this.rail.disabled=true
    label.textContent='取消导出'
    this.root.classList.add('recording')
    let fallback=false
    try{
      const {formats,printFilm}=await import('../scene/ExportFilm')
      const codec=await formats(width,height)
      job.signal.throwIfAborted()
      if(!codec) { fallback=true;return }
      this.engine.setSize(width,height)
      const result=await printFilm(stage,this.image,this.sound,this.rate,codec,job.signal,(t,p)=>{
        this.t=t
        this.readouts()
        label.textContent='取消 · '+p+'%'
      })
      job.signal.throwIfAborted()
      save(result,this.name(codec.kind))
      this.notice('已导出 60 帧 / 秒片段')
    } catch(error) {
      if(!job.signal.aborted){
        console.warn('Fixed-rate export unavailable',error)
        fallback=true
      }
    } finally {
      this.encoding=undefined
      this.recording=this.rail.disabled=false
      this.root.classList.remove('recording')
      label.textContent='导出片段'
      if(!this.events.signal.aborted){
        this.t=position
        this.restoreSize()
        this.dirty=true
        if(fallback) this.liveClip()
      }
    }
  }

  private liveClip(){
    if(!this.canvas.captureStream || typeof MediaRecorder==='undefined'){
      this.notice('当前浏览器不支持视频编码，仍可保存照片')
      return
    }
    const type=['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/mp4','video/webm']
      .find(format=>MediaRecorder.isTypeSupported(format))
    if(!type){this.notice('浏览器不支持导出录像');return}
    const stream=this.image.captureStream(60)
    const bus=this.sound.capture()
    if(bus)stream.addTrack(bus.track)
    const cleanup=()=>{
      bus?.disconnect()
      stream.getVideoTracks().forEach(track=>track.stop())
      this.recording=false
      this.root.classList.remove('recording')
      this.rail.disabled=false
      this.clip.querySelector('span')!.textContent='导出片段'
      this.recorder=undefined
    }
    try {
      this.notice('正在实时录制，保持窗口可见')
      const r=this.recorder=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:14000000})
      const data:Blob[]=[]
      let failed=false
      r.ondataavailable=e=>{if(e.data.size)data.push(e.data)}
      r.onerror=()=>{failed=true;this.notice('录制中断')}
      r.onstop=()=>{
        cleanup()
        if(failed || this.events.signal.aborted)return
        if(!data.length){this.notice('未录到画面');return}
        save(new Blob(data,{type}),this.name(type.startsWith('video/mp4')?'mp4':'webm'))
        this.notice('已导出片段')
      }
      this.rail.disabled=true
      this.root.classList.add('recording')
      this.clip.querySelector('span')!.textContent='停止导出'
      this.recording=true
      this.start(true)
      r.start(500)
    }catch{
      cleanup()
      this.halt()
      this.notice('当前浏览器无法录制')
    }
  }

  private resize=()=>{
    if(this.encoding){this.encoding.abort();return}
    if(this.recording)this.halt()
    this.engine.resize()
    this.dirty=true
  }

  setQuality(quality: QualityProfile) {
    this.quality = quality
  }

  private branch() {
    if (!this.retry || this.recording || this.encoding) return
    const plan=retakePlan(this.reel,this.t)
    if (!plan) return
    this.dispose()
    this.retry(plan)
  }

  private close(resume:boolean) {
    this.dispose()
    this.exit(resume)
  }

  private key=(e:KeyboardEvent)=>{
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.code==='Escape'||e.code==='KeyP'){
      e.preventDefault()
      e.stopPropagation()
      if(!e.repeat) this.close(e.code==='KeyP')
      return
    }
    if (this.stable<4 || !this.stage)return
    if (this.encoding) return
    const lens=this.stage.lens
    if(this.recording && e.code!=='Space'&&e.code!=='KeyH')return
    switch(e.code) {
      case 'Space': if(!e.repeat) this.playing ? this.halt() : this.start();break
      case 'ArrowLeft': this.seek(Math.round(this.t)-1);break
      case 'ArrowRight': this.seek(Math.round(this.t)+1);break
      case 'BracketLeft': case 'BracketRight': {
        const next=e.code==='BracketRight'
        const marks=this.reel.notes()
        const mark=next ? marks.find(m=>m.tick>this.t+.1) : marks.reverse().find(m=>m.tick<this.t-.1)
        if(mark){
          this.seek(mark.tick)
          this.notice(mark.label+' · '+this.timeCaption(mark.tick))
        }else this.seek(next?this.reel.last:this.reel.first)
        break
      }
      case 'KeyR':if(!e.repeat)this.branch();break
      case 'KeyC':if(!e.repeat)this.compare();break
      case 'KeyQ':this.stage.manual();lens.lift=clamp(lens.lift-.08,-1.1,1.5);break
      case 'KeyE':this.stage.manual();lens.lift=clamp(lens.lift+.08,-1.1,1.5);break
      case 'KeyH':if(!e.repeat)this.root.classList.toggle('clean');break
      case 'Digit1': this.preset('pursuit');break
      case 'Digit2': this.preset('portrait');break
      case 'Digit3': if(this.stage.flight)this.preset('arrow');break
      case 'Digit4':this.preset('story');break
      case 'KeyS':if(!e.repeat)void this.take();break
      default:return
    }
    e.preventDefault()
    this.dirty=true
  }

  private click=(e:MouseEvent)=>{
    const button=(e.target as Element).closest<HTMLButtonElement>('[data-cam]')
    if(!button)return
    const id=button.dataset.cam
    if(id==='close') {this.close(true);return}
    if (!this.stage || this.stable<4 || (this.recording&&id!=='movie'))return
    switch(id){
      case 'pursuit': case 'portrait': case 'arrow': case 'story':this.preset(id);break
      case 'play':this.playing ? this.halt(): this.start();break
      case 'back':this.seek(this.stage.bounds.first);break
      case 'best':this.flip();break
      case 'pair':this.compare();break
      case 'event':this.seek(Number(button.dataset.tick));this.notice(button.dataset.info!);break
      case 'speed':this.rate=this.rate===1?.125:2*this.rate;this.speed.textContent=this.rate+'×';break
      case 'retake':this.branch();break
      case 'take':void this.take();break
      case 'movie':void this.film();break
    }
  }

  private press=(e:PointerEvent)=>{
    if ((e.target as Element).closest('header,.camera-tray'))return
    this.root.setPointerCapture(e.pointerId)
    this.drag={id:e.pointerId,x:e.clientX,y:e.clientY}
    this.root.classList.add('dragging')
  }

  private release=(e:PointerEvent)=>{
    if(this.drag?.id!==e.pointerId)return
    this.drag=undefined
    this.root.classList.remove('dragging')
  }

  private move=(e:PointerEvent)=>{
    if(!this.stage || this.recording || this.drag?.id!==e.pointerId)return
    const lens=this.stage.manual()
    const factor=Math.min(1.1,29/lens.focal)
    lens.yaw-=(e.clientX-this.drag.x)*.005*factor
    lens.tilt=clamp(lens.tilt-(e.clientY-this.drag.y)*.004*factor,-.76,1.36)
    this.drag.x=e.clientX
    this.drag.y=e.clientY
    this.dirty=true
  }

  private wheel=(e:WheelEvent)=>{
    e.preventDefault()
    if(!this.stage || this.recording)return
    const lens=this.stage.manual()
    const factor=Math.exp(clamp(e.deltaY,-120,120)*.00185)
    if(e.shiftKey)lens.radius=clamp(lens.radius*factor,.78,9)
    else lens.focal=clamp(lens.focal/factor,14,105)
    this.dirty=true
  }

  dispose(){
    this.events.abort()
    this.encoding?.abort()
    this.restoreSize()
    this.halt()
    cancelAnimationFrame(this.mount)
    this.engine.stopRenderLoop(this.frame)
    this.pair?.dispose()
    this.pair=undefined
    this.stage?.dispose()
    window.clearTimeout(this.hintTimer)
    this.root.remove()
    document.body.classList.remove('photographing')
    if(this.priorFocus instanceof HTMLElement) this.priorFocus.focus()
  }
}
