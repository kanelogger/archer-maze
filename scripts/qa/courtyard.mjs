// ego-lite only. DOM input, real-time simulation. This routine observes the
// rendered frame and audio bus. It never advances the match or edits actors.
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { pickRole } from './pick-role.mjs'

export async function observe(){
  window.faults=[]
  addEventListener('error',e=>faults.push(e.message))
  addEventListener('unhandledrejection',e=>faults.push(String(e.reason)))
  const error=console.error
  console.error=(...args)=>{faults.push(args.join(' ').slice(0,1800));error.apply(console,args)}
  const module=path=>import(performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname===path).at(-1)?.name??path)
  const {SoundEngine}=await module('/src/audio/SoundEngine.ts')
  const prepare=SoundEngine.prototype.prepare
  SoundEngine.prototype.prepare=function(ctx){
    prepare.call(this,ctx)
    if(typeof OfflineAudioContext!=='undefined'&&ctx instanceof OfflineAudioContext)return
    // Measure the game mix without waking anyone. Only this page is silent.
    this.meter.disconnect(ctx.destination)
    const sink=ctx.createGain()
    sink.gain.value=0
    this.meter.connect(sink).connect(ctx.destination)
  }
  const {MatchSession}=await module('/src/scene/MatchSession.ts')
  const proto=MatchSession.prototype
  const engines=new WeakSet()
  const build=proto.prepare
  proto.prepare=function(budget){
    const engine=this.scene.getEngine()
    if(!engines.has(engine)){
      engine.onEffectErrorObservable.add(({errors})=>faults.push(String(errors).slice(0,1500)))
      engines.add(engine)
    }
    return build.call(this,budget)
  }
  const frame=proto.frame
  const live=new WeakMap()
  Object.defineProperty(window,'session',{configurable:true,get:()=>live.get(window.__debug?.game)})
  proto.frame=function(...args) {
    live.set(this.game,this)
    return frame.apply(this,args)
  }
}

export async function launch(page,{seed=42,role='archer',width=1920,height=Math.round(width*9/16),port=5173,dir,menu=false}={}){
  if(!isAbsolute(dir)||!Number.isInteger(port)||!Number.isInteger(seed))throw Error('Local evidence directory, port and seed required')
  await mkdir(dir,{recursive:true})
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  await page.goto('http://localhost:'+port+'/?seed='+seed)
  await page.waitForFunction(()=>window.__debug?.stats().state==='home')
  const snap=await page.snapshot()
  const ref=snap.split('\n').find(r=>r.includes('button[')&&r.includes('开始游戏'))?.match(/@\d+/)?.[0]
  if(!ref)throw Error(snap)
  await page.evaluate(observe)
  if(menu)await page.screenshot({path:join(dir,'title.png')})
  await page.click(ref)
  if(menu){
    await page.snapshot()
    await page.evaluate(()=>Promise.all(document.querySelector('#role-select').getAnimations().map(a=>a.finished)))
    await page.screenshot({path:join(dir,'classes.png')})
  }
  const start=performance.now()
  await pickRole(page,role)
  await page.waitForFunction(()=>window.__debug?.game?.tick>=7&&!!window.session||window.faults?.length,undefined,{timeout:30000})
  const failures=await page.evaluate(()=>window.faults?.slice(-4))
  if(failures?.length)throw Error('Battlefield failed to launch '+failures.join(' / ').slice(-1600))
  const info=await page.evaluate(()=>{
    const gl=document.querySelector('#world').getContext('webgl2')
    const ext=gl.getExtension('WEBGL_debug_renderer_info')
    return {...__debug.stats(),renderer:ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),aa:gl.getParameter(gl.SAMPLES)}
  })
  console.log({seed,role,ms:performance.now()-start,width:info.width,height:info.height,renderer:info.renderer,quality:info.quality})
  return info
}

async function recording(){
  const tap=session.sound.ctx.createMediaStreamDestination()
  session.sound.meter.connect(tap)
  const stream=document.querySelector('#world').captureStream(60)
  stream.addTrack(tap.stream.getAudioTracks()[0])
  const rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8,opus',videoBitsPerSecond:20000000,audioBitsPerSecond:192000})
  const chunks=[]
  rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
  window.stopMovie=()=>new Promise(resolve=>{
    rec.onstop=()=>{
      session.sound.meter.disconnect(tap)
      for(const t of stream.getTracks())t.stop()
      resolve(URL.createObjectURL(new Blob(chunks,{type:rec.mimeType})))
    }
    rec.stop()
  })
  rec.start(1000)
}

async function storeClip(page,path){
  const url=await page.evaluate(()=>stopMovie())
  await page.fetch(url,{saveAs:path,timeout:50000})
  await page.evaluate(url=>URL.revokeObjectURL(url),url)
}

async function check(page){
  const result=await page.evaluate(()=>{
    const issues=[...faults]
    const cache=window.session?.scene?.getEngine()?._compiledEffects
    for(const entry of Object.values(cache??{})){
      const error=entry.getCompilationError?.()
      if(error)issues.push(error.slice(0,1500))
    }
    return {issues,gl:document.querySelector('#world').getContext('webgl2').getError()}
  })
  if(result.gl||result.issues.length)throw Error(JSON.stringify(result))
}

export async function survey(page,opts){
  const {dir}=opts
  const path=name=>join(dir,name)
  const save=(file,data)=>writeFile(path(file+'.json'),JSON.stringify(data,null,2))
  const shot=async name=>{
    const state=await page.evaluate(()=>({...__debug.stats(),tick:__debug.game.tick,self:__debug.game.actors[0]}))
    await page.screenshot({path:path(name+'.png')})
    await save(name,state)
  }
  const reach=tick=>page.waitForFunction(n=>__debug.game.tick>=n,tick,{timeout:35000})
  const first=await launch(page,{ ...opts,seed:42,menu:true })
  await reach(25)
  await shot('start')
  await page.keyboard.press('h')
  await reach(56)
  await shot('quiet')
  await page.mouse.down({button:'left',label:'持续瞄准满弓'})
  await reach(130)
  await shot('draw')
  await page.mouse.up({button:'left',label:'发射第一箭'})
  await page.evaluate(()=>{
    const samples=window.idle=[]
    let last
    function next(t){
      if(last)samples.push(t-last)
      last=t
      if(samples.length<240)requestAnimationFrame(next)
    }
    requestAnimationFrame(next)
  })
  await page.waitForFunction(()=>window.idle.length>=240,undefined,{timeout:30000})
  const profile=await page.evaluate(()=>({intervals:idle,info:__debug.stats()}))
  await save('idle',{first,profile})
  await page.keyboard.down('s')
  await page.waitForFunction(()=>__debug.stats().closeMix>.98||__debug.game.tick>400)
  await page.keyboard.up('s')
  await page.mouse.down({button:'left',label:'测试近身拉弓'})
  const now=await page.evaluate(()=>__debug.game.tick)
  await reach(now+47)
  await shot('near')
  await page.mouse.up({button:'left',label:'试射近身箭矢'})
  await reach(1092)
  await shot('rain')
  await reach(1118)
  await shot('flash')
  await check(page)
  await launch(page,{ ...opts,seed:3 })
  await page.evaluate(recording)
  await page.evaluate(()=>{
    const scene=window.session
    const g=scene.game
    const next=g.tick+10
    const send=(code,down)=>window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}))
    const sequence=new Map([[0,['Space',true]],[3,['Space',false]],[86,['KeyW',true]],[101,['Space',true]],[104,['Space',false]],[172,['KeyW',false]],[192,['KeyD',true]],[200,['KeyQ',true]],[202,['KeyQ',false]],[221,['KeyD',false]],[249,['KeyA',true]],[273,['KeyA',false]]])
    const trace=window.trace={start:next,frames:[],sounds:[],inputs:[]}
    for(const name of ['landing','footfall']){
      const play=scene.sound[name]
      if(!play)continue
      scene.sound[name]=function(...args){
        if(!args[0]?.id)trace.sounds.push([g.tick-next,name,g.actors[0].y])
        return play.apply(this,args)
      }
    }
    const present=scene.presentStep.bind(scene)
    scene.presentStep=()=>{
      present()
      const a=g.actors[0],n=g.tick-next
      trace.frames.push([n,a.x,a.z,a.y,a.vy,scene.sound.steps,scene.view.distance,scene.world.assets.rigs[0].boots.map(b=>[b.landed,b.ankle.y])])
      const input=sequence.get(n)
      if(input){send(...input);trace.inputs.push([n,...input])}
      if(n>=319){scene.presentStep=present;trace.done=true}
    }
  })
  await page.waitForFunction(()=>window.trace?.done,undefined,{timeout:12000})
  await storeClip(page,path('steps.webm'))
  await save('steps',await page.evaluate(()=>trace))
  await check(page)
  await page.goto('about:blank')
}

export async function encounter(page,opts){
  const {dir,role='assassin',seed=1,seconds=20}=opts
  await launch(page,{...opts,role,seed})
  await page.waitForFunction(()=>__debug.game.time>=.85)
  await page.evaluate(async seconds=>{
    const {play}=await import('/scripts/qa/player-input.ts')
    window.pilot=play(seconds)
  },seconds)
  const photos=[]
  for(const [n,sec] of (opts.times??[1.4,3.3,5.9,7.1,10,12,13.3,15.8,18.7,20]).entries()){
    await page.waitForFunction(t=>__debug.game.time>=t,sec)
    const state=await page.evaluate(()=>({...__debug.stats(),tick:__debug.game.tick,self:__debug.game.actors[0]}))
    const file=role+'-'+(n+1)+'.png'
    photos.push({file,...state})
    await page.screenshot({path:join(dir,file)})
  }
  await page.waitForFunction(()=>!window.pilot.report().running)
  await writeFile(join(dir,role+'-photos.json'),JSON.stringify({photos,pilot:await page.evaluate(()=>pilot.report())},null,2))
  await check(page)
  await page.goto('about:blank')
}

export async function corridor(page, opts){
  const {dir}=opts
  for(const role of opts.roles??['archer','assassin']){
    await launch(page,{...opts,seed:3,role})
    await page.keyboard.down('s')
    await page.waitForFunction(()=>__debug.stats().closeMix>.98||__debug.game.tick>185)
    await page.keyboard.up('s')
    const state=await page.evaluate(()=>__debug.stats())
    if(state.closeMix<.96)throw Error('Missed wall '+state.arm)
    const stop=await page.evaluate(()=>__debug.game.tick)
    await page.waitForFunction(n=>__debug.game.tick>=n,stop+20)
    await page.screenshot({path:join(dir,role+'-guard.png')})
    await page.mouse.down({button:'left',label:'检查贴墙武器特写'})
    const n=await page.evaluate(()=>__debug.game.tick)
    await page.waitForFunction(t=>__debug.game.tick>=t,n+(role==='archer'?45:4))
    await page.screenshot({path:join(dir,role+'-wall.png')})
    await page.mouse.up({button:'left',label:'松开攻击按键'})
    await writeFile(join(dir,role+'-wall.json'),JSON.stringify(state,null,2))
    await check(page)
  }
  await page.goto('about:blank')
}

// Collect GPU times asynchronously on an uninterrupted real game. Recording
// and readback are deliberately separate from these measurements.
export async function frameCost(page,opts){
  const {dir,role='archer',seed=1,seconds=12,idle=false}=opts
  const info=await launch(page,{...opts,role,seed})
  if(opts.probesOnly)await page.evaluate(()=>session.world.assets.light.pool?.setActive(session.scene,false))
  await page.evaluate(async({seconds,idle})=>{
    const {play}=await import('/scripts/qa/player-input.ts')
    const g=session.game
    const gl=document.querySelector('#world').getContext('webgl2')
    const timer=gl.getExtension('EXT_disjoint_timer_query_webgl2')
    const report=window.cost={frames:[],gpu:[],limits:[],poses:[],invalid:0,ready:false,stats:{}}
    const results=[]
    const link=gl.linkProgram
    gl.linkProgram=function(program){
      report.limits.push(['shader',g.tick])
      return link.call(this,program)
    }
    let n=0,last=0,playing=false,pilot
    function collect(){
      if(!timer||!results.length)return
      const lost=gl.getParameter(timer.GPU_DISJOINT_EXT)
      while(results.length&&(lost||gl.getQueryParameter(results[0][1],gl.QUERY_RESULT_AVAILABLE))){
        const [id,q]=results.shift()
        if(lost)report.invalid++
        else report.gpu.push([id,gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6])
        gl.deleteQuery(q)
      }
    }
    const frame=session.frame.bind(session)
    session.frame=dt=>{
      if(!playing&&g.tick>=60){
        report.start=g.tick
        playing=true
        if(!idle)pilot=play(seconds)
      }
      if(!playing)return frame(dt)
      if(n%8===0)collect()
      const now=performance.now()
      const query=timer&&n%3===0&&gl.createQuery()
      if(query)gl.beginQuery(timer.TIME_ELAPSED_EXT,query)
      frame(dt)
      const elapsed=performance.now()-now
      if(query){
        gl.endQuery(timer.TIME_ELAPSED_EXT)
        results.push([n,query])
      }
      if(last)report.frames.push([n,now-last,elapsed,session.meter.drawCallsCounter.current,g.tick])
      if(n%30===0){
        const a=g.actors[0]
        report.poses.push([n,g.tick,a.x,a.z,a.yaw,a.pitch,a.hp,a.xp])
        if(n%600===0) report.limits.push(['sample',g.tick,performance.memory?.usedJSHeapSize,__debug.stats().audio.voices])
      }
      last=now
      n++
      if(g.tick>=report.start+60*seconds||g.done){
        session.frame=frame
        pilot?.stop()
        gl.linkProgram=link
        report.stats=__debug.stats()
        report.run=pilot?.report()
        let attempts=0
        function finish(){
          collect()
          if(results.length&&attempts++<60)requestAnimationFrame(finish)
          else{
            report.pending=results.length
            for(const [,q] of results)gl.deleteQuery(q)
            report.ready=true
          }
        }
        requestAnimationFrame(finish)
      }
    }
  },{seconds,idle})
  await page.waitForFunction(()=>window.cost?.ready||window.faults?.length,undefined,{timeout:20000+seconds*1800})
  const result=await page.evaluate(()=>cost)
  await check(page)
  const distribution=values=>{
    if(!values.length)return null
    const sorted=values.sort((a,b)=>a-b)
    const at=p=>+sorted[Math.floor((sorted.length-1)*p)].toFixed(3)
    return {n:values.length,avg:+(values.reduce((a,b)=>a+b,0)/values.length).toFixed(3),p50:at(.5),p95:at(.95),p99:at(.99),max:at(1)}
  }
  const col=i=>distribution(result.frames.map(f=>f[i]))
  const summary={seed,role,seconds,probesOnly:!!opts.probesOnly,first:result.start,interval:col(1),cpu:col(2),gpu:distribution(result.gpu.map(f=>f[1])),
    draws:col(3),over33:result.frames.filter(f=>f[1]>33.4).length,skipped:result.run?.skipped,quality:result.stats.quality,
    invalid:result.invalid,pending:result.pending}
  console.log(summary)
  await writeFile(join(dir,role+(idle?'-idle':'')+'-timing.json'),JSON.stringify({summary,info,...result}))
  if(seconds>=300){
    const snap=await page.snapshot()
    await page.screenshot({path:join(dir,role+'-results.png')})
    await writeFile(join(dir,role+'-results.txt'),snap)
  }
  await page.goto('about:blank')
}

// Real-time gameplay with a repeatable DOM pilot and optional proof frames.
// Save actual poses beside every frame, so divergent runs can be discarded.
export async function route(page,opts){
  const {dir,role='archer',seed=1,seconds=23,stills=[],movie=true,begin=60,eachStep=false}=opts
  const info=await launch(page,{...opts,role,seed})
  if(movie)await page.evaluate(recording)
  await page.evaluate(async({seconds,stills,begin,eachStep})=>{
    const {play}=await import('/scripts/qa/player-input.ts')
    const g=session.game,canvas=document.querySelector('#world')
    const trace=window.routeLog={poses:[],events:[],pictures:[],time:g.time,eachStep}
    const tasks=window.pictures=[]
    let pilot
    const frame=session.frame.bind(session),present=session.presentStep.bind(session)
    session.presentStep=()=>{
      present()
      const a=g.actors[0],v=session.view
      if(eachStep && g.tick>=begin) {
        if(pilot)pilot.sample()
        else {trace.begin=g.tick;pilot=play(seconds,true)}
      }
      trace.poses.push([g.tick,a.x,a.z,a.vx,a.vz,a.yaw,a.pitch,v.distance,v.closeMix,v.weaponMix,a.charge,a.cooldown,a.hp,a.y])
      for(const e of g.events)if(!e.actor||e.source===0||e.type==='chime')trace.events.push([g.tick,e])
    }
    session.frame=dt=>{
      if(!eachStep&&!pilot&&g.tick>=begin){
        trace.begin=g.tick
        pilot=play(seconds)
      }
      frame(dt)
      if(stills.length&&g.tick>=stills[0]){
        const wanted=stills.shift()
        trace.pictures.push([wanted,g.tick])
        tasks.push(new Promise(resolve=>canvas.toBlob(b=>resolve(URL.createObjectURL(b)),'image/png')))
      }
      if(pilot&&!pilot.report().running){
        trace.report=pilot.report()
        trace.final=__debug.stats()
        session.frame=frame
        session.presentStep=present
        trace.done=true
      }
    }
  },{seconds,stills,begin,eachStep})
  await page.waitForFunction(()=>window.routeLog?.done||window.faults?.length,undefined,{timeout:seconds*1800+15000})
  await check(page)
  if(movie)await storeClip(page,join(dir,role+'-route.webm'))
  const report=await page.evaluate(()=>routeLog)
  console.log(report.report,report.pictures)
  await writeFile(join(dir,role+'-route.json'),JSON.stringify({info,...report}))
  const urls=await page.evaluate(()=>Promise.all(window.pictures))
  for(const [i,url] of urls.entries()){
    await page.fetch(url,{saveAs:join(dir,role+'-tick-'+report.pictures[i][0]+'.png')})
    await page.evaluate(url=>URL.revokeObjectURL(url),url)
  }
  await page.goto('about:blank')
}

// The armour in seed 23 sits at the other end of the first straight.
// Walk to it normally, jump in place, burst left on landing, then jump
// through the return step. Never insert a power, suppress AI, or move time.
export async function crossing(page,opts){
  const {dir,role='archer',first=30,seed=23}=opts
  const info=await launch(page,{...opts,role,seed})
  await page.evaluate(recording)
  await page.evaluate(({first,seed})=>{
    const g=session.game, a=g.actors[0]
    const test=window.crossing={rows:[],shield:[],commands:[],events:[],poses:[],start:g.tick}
    const key=(code,on)=>{
      test.commands.push([g.tick,code,on])
      window.dispatchEvent(new KeyboardEvent(on?'keydown':'keyup',{code}))
    }
    const wards=session.world.assets.wards, render=wards.render.bind(wards)
    wards.render=pose=>{
      render(pose)
      const p=pose[0]
      if(p.armor){
        test.shield.push([g.tick,p.y,p.scale,wards.bubbles[1],p.armor,p.invulnerable,p.x,p.z])
      }
    }
    const initial=Math.max(g.tick+2,first)
    const moves=new Map([[15,['Space',true]],[17,['Space',false]],[85,['KeyA',true]],[86,['KeyQ',true]],
      [87,['KeyQ',false]],[88,['KeyA',false]],[262,['Space',true]],[265,['Space',false]],[280,['KeyD',true]],
      [281,['KeyQ',true]],[282,['KeyQ',false]],[283,['KeyD',false]]])
    const present=session.presentStep.bind(session)
    session.presentStep=()=>{
      present()
      if(g.tick===initial)key('KeyW',true)
      if(!test.equip&&a.armor){
        test.equip=g.tick
        key('KeyW',false)
        if(seed===574)key('KeyS',true)
        else test.ready=g.tick
      }
      if(test.equip&&!test.ready&&a.x<=65.3){
        key('KeyS',false)
        test.ready=g.tick
      }
      const k=g.tick-test.ready
      const pair=moves.get(k)
      if(pair)key(...pair)
      for(const e of g.events)if(e.actor===0)test.events.push([g.tick,e])
      test.rows.push([g.tick,a.x,a.y,a.z,a.hp,a.armor,a.stepCooldown,a.vx,a.vz,a.invulnerable])
      if(k>=328||g.tick>780){test.done=true;session.presentStep=present}
    }
    const canvas=document.querySelector('#world')
    const stamps=new Map([[5,'armoured'],[27,'rise'],[41,'apex'],[67,'land'],[90,'launch'],[96,'glide'],[102,'brake'],[109,'wake'],[125,'still'],[290,'vault'],[299,'descent']])
    const frame=session.frame.bind(session)
    window.stills=[]
    session.frame=dt=>{
      frame(dt)
      if(test.done){session.frame=frame;wards.render=render;return}
      const k=g.tick-test.ready
      for(const [index,label] of stamps){
        if(!(k>=index))continue
        stamps.delete(index)
        test.poses.push([g.tick,label])
        window.stills.push(new Promise(resolve=>canvas.toBlob(b=>resolve(URL.createObjectURL(b)),'image/png')))
      }
    }
  },{first,seed})
  await page.waitForFunction(()=>window.crossing?.done||window.faults?.length,undefined,{timeout:30000})
  await check(page)
  await storeClip(page,join(dir,role+'-crossing.webm'))
  const report=await page.evaluate(()=>crossing)
  const airborne=report.shield.filter(r=>r[1]>.02)
  const bursts=report.events.filter(([,e])=>e.type==='evade').map(([tick,e])=>{
    const samples=report.rows.filter(s=>s[0]>=tick&&s[0]<tick+20)
    return {tick,distance:Math.max(...samples.map(p=>Math.hypot(p[1]-e.x,p[3]-e.z))),peak:Math.max(...samples.map(p=>Math.hypot(p[7],p[8])))}
  })
  const summary={equip:report.equip,bursts,airSamples:airborne.length,drift:Math.max(0,...airborne.map(p=>Math.abs(p[3]-p[1]-.96*p[2])))}
  console.log(summary)
  await writeFile(join(dir,role+'-crossing.json'),JSON.stringify({info,summary,...report}))
  const urls=await page.evaluate(()=>Promise.all(window.stills))
  for(const [i,url] of urls.entries()){
    await page.fetch(url,{saveAs:join(dir,role+'-'+report.poses[i][1]+'.png')})
    await page.evaluate(url=>URL.revokeObjectURL(url),url)
  }
  if(opts.camera){
    await page.keyboard.press('p')
    await page.waitForFunction(()=>__debug.stats().state==='camera')
    console.log(await page.snapshot())
  }else await page.goto('about:blank')
}

// Real idle, draw and loose on the starting lane, inspected with the
// built-in camera room. The slider changes only playback, never live time.
export async function study(page,opts){
  const {dir,role='archer'}=opts
  await launch(page,{...opts,role,seed:574})
  await page.evaluate(()=>{
    const original=session.presentStep.bind(session), canvas=document.querySelector('#world')
    window.interactions=[]
    const input=(target,type,props)=>target.dispatchEvent(Object.assign(new Event(type),props))
    session.presentStep=()=>{
      original()
      const t=__debug.game.tick
      if(t===34)input(window,'keydown',{code:'KeyW'})
      if(t===101)input(window,'keyup',{code:'KeyW'})
      if(t===139)input(canvas,'mousedown',{button:0})
      if(t===215)input(window,'mouseup',{button:0})
      if(t>=263)session.presentStep=original
      for(const e of __debug.game.events)if(!e.actor)window.interactions.push([t,e.type])
    }
  })
  await page.waitForFunction(()=>__debug.game.tick>=265,undefined,{timeout:13000})
  await page.keyboard.press('p')
  await page.waitForFunction(()=>document.querySelector('#camera-room.ready'),undefined,{timeout:20000})
  const snapshot=await page.snapshot()
  if(!snapshot.includes('回看时间'))throw Error(snapshot)
  console.log(await page.evaluate(()=>window.interactions))
  const settle=()=>page.evaluate(async()=>{for(let i=0;i<3;i++)await new Promise(requestAnimationFrame)})
  const snap=async(label,n)=>{
    await page.evaluate(t=>{
      const slider=document.querySelector('input[aria-label=回看时间]')
      slider.value=t
      slider.dispatchEvent(new Event('input',{bubbles:true}))
    },n)
    await settle()
    await page.screenshot({path:join(dir,role+'-'+label+'.png')})
  }
  await page.keyboard.press('2')
  await page.keyboard.press('h')
  const pose=[['idle',132],['half',160],['draw',202],['release',218],['relax',226]]
  for(const [label,tick] of pose)await snap('front-'+label,tick)
  await page.mouse.move(940,470,{label:'设置摄影环绕起点'})
  await page.mouse.down({button:'left',label:'开始环绕摄影'})
  await page.mouse.move(735,470,{steps:5,label:'绕至人物正面'})
  await page.mouse.up({button:'left',label:'停止环绕摄影'})
  for(const [label,tick] of pose)await snap('side-'+label,tick)
  if(opts.macro){
    for(let i=0;i<3;i++)await page.keyboard.press('e')
    for(let i=0;i<5;i++)await page.mouse.wheel(0,-111,{label:'拉近眼睛与兜帽'})
    await page.keyboard.down('Shift')
    await page.mouse.wheel(0,-96,{label:'调整镜头与角色距离'})
    await page.keyboard.up('Shift')
    for(const [label,tick] of pose)await snap('eye-'+label,tick)
    for(const tick of [46,49,52,54,57,61,64])await snap('motion-'+tick,tick)
    await page.keyboard.press('2')
    await settle()
    await page.mouse.move(940,470,{label:'重置侧面机位起点'})
    await page.mouse.down({button:'left',label:'重新环绕摄影'})
    await page.mouse.move(735,470,{steps:5,label:'回到人物正面'})
    await page.mouse.up({button:'left',label:'结束环绕'})
  }
  await page.mouse.move(920,470,{label:'设置第二机位起点'})
  await page.mouse.down({button:'left',label:'拉动摄影机位'})
  await page.mouse.move(1338,470,{steps:6,label:'绕至持弓左侧'})
  await page.mouse.up({button:'left',label:'固定侧面摄影机'})
  for(const [label,tick] of pose)await snap('opposite-'+label,tick)
  await check(page)
  await page.keyboard.press('p')
  await page.goto('about:blank')
}

export async function approach(page,opts){
  const {dir}=opts
  const settle=async steps=>{
    const tick=await page.evaluate(()=>__debug.game.tick)
    await page.waitForFunction(t=>__debug.game.tick>=t,tick+steps)
  }
  const turn=(dx,dy)=>page.evaluate(({dx,dy})=>{
    const canvas=document.querySelector('#world')
    const send=(target,name,data)=>target.dispatchEvent(Object.assign(new Event(name),data))
    send(canvas,'mousedown',{button:2,clientX:0,clientY:0})
    send(document,'mousemove',{movementX:dx,movementY:dy,clientX:dx,clientY:dy})
    send(window,'mouseup',{button:2})
  },{dx,dy})
  await launch(page,{...opts,seed:3})
  await page.keyboard.press('h')
  await page.keyboard.down('s')
  await page.waitForFunction(()=>__debug.stats().closeMix>.98)
  await settle(13)
  await page.keyboard.up('s')
  await turn(1164,0)
  await settle(42)
  const snap=async id=>{
    await page.screenshot({path:join(dir,id+'.png')})
    await writeFile(join(dir,id+'.json'),JSON.stringify(await page.evaluate(()=>({self:__debug.game.actors[0],...__debug.stats()}))))
  }
  await snap('stone-idle')
  await page.mouse.down({button:'left',label:'正对墙测试弓弦'})
  await settle(45)
  await snap('stone-full')
  await page.keyboard.down('s')
  await settle(12)
  await page.keyboard.up('s')
  await snap('stone-back')
  await turn(271,-17)
  await page.keyboard.down('w')
  await settle(34)
  await page.keyboard.up('w')
  await settle(14)
  await snap('stone-corner')
  await page.mouse.up({button:'left',label:'正面贴墙射箭'})
  await check(page)
  await launch(page,{...opts,seed:1})
  await page.keyboard.press('h')
  await turn(582,-138)
  await settle(30)
  await snap('east')
  await page.keyboard.press('Space')
  await settle(24)
  await snap('east-jump')
  await check(page)
  for (const [seed,dx] of [[38,432],[74,479]]){
    await launch(page,{...opts,seed})
    await page.keyboard.press('h')
    await turn(dx,-141)
    await settle(10)
    await snap('level-'+seed)
    await settle(18)
    await snap('level-b-'+seed)
    await page.evaluate(()=>{
      window.dispatchEvent(new KeyboardEvent('keydown',{code:'Space'}))
      window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space'}))
    })
    await page.waitForFunction(()=>__debug.game.actors[0].y>2.06,undefined,{timeout:3500})
    await snap('summit-'+seed)
    await check(page)
  }
  await page.goto('about:blank')
}

export async function panels(page,opts){
  for(const width of opts.widths??[1920,1280,854]){
    const role=opts.role??'archer'
    const dir=join(opts.dir,String(width))
    const shot=async label=>{
      await page.screenshot({path:join(dir,label+'.png')})
      console.log(width,label,await page.evaluate(()=>({tick:__debug.game.tick,
        events:__debug.game.events.map(e=>e.type),hp:__debug.game.actors[0].hp,armor:__debug.game.actors[0].armor})))
    }
    await launch(page,{...opts,role,seed:574,width,dir})
    await page.waitForFunction(()=>__debug.game.tick>21)
    await shot('start')
    await page.keyboard.press('h')
    await shot('minimal')
    await page.keyboard.press('h')
    await page.keyboard.down('w')
    await page.waitForFunction(()=>__debug.game.actors[0].armor>0||__debug.game.tick>390)
    await page.keyboard.up('w')
    await page.keyboard.down('s')
    await page.keyboard.press('q')
    await page.waitForFunction(()=>__debug.game.actors[0].stepCooldown<2.59)
    await page.keyboard.up('s')
    await shot('cooldown')
    await page.keyboard.down('m')
    await page.waitForFunction(()=>session.controls.mapExpanded)
    await shot('map')
    await page.keyboard.up('m')
    await check(page)
    await launch(page,{...opts,role,seed:1,width,dir})
    await page.waitForFunction(()=>__debug.game.tick>=59)
    await page.evaluate(async()=>{
      const {play}=await import('/scripts/qa/player-input.ts')
      window.pilot=play(24)
      const start=performance.now()
      function poll(){
        if(performance.now()-start>21000||__debug.game.events.some(e=>e.type==='hurt'&&!e.actor))window.hit=true
        else requestAnimationFrame(poll)
      }
      poll()
    })
    await page.waitForFunction(()=>window.hit,undefined,{timeout:28000})
    await shot('contact')
    await page.evaluate(()=>pilot.stop())
    await check(page)
  }
  await page.goto('about:blank')
}

// Each row is an input delivered just before the specified simulation
// tick. No state mutation, time scaling, fixture actors or RNG changes.
export async function actions(page,opts) {
  const {dir,role='archer',seed=574,inputs,stills=[],end=338,camera=false,name='take',movie=true}=opts
  const info=await launch(page,{...opts,role,seed})
  if(movie)await page.evaluate(recording)
  await page.evaluate(({inputs,end,stills,webp})=>{
    const canvas=document.querySelector('#world'),g=session.game
    const log=window.pilotLog={first:g.tick,actions:[],events:[],samples:[],stills:[],frames:[],lampChanges:[],meter:[]}
    let lamps=-1
    const tear=session.sound.rend?.bind(session.sound)
    if(tear)session.sound.rend=(p,r,delay)=>{(log.cuts??=[]).push([g.tick,p.x,p.y,p.z,r,delay]);tear(p,r,delay)}
    const crush=session.sound.crunch?.bind(session.sound)
    if(crush)session.sound.crunch=(p,n)=>{(log.glass??=[]).push([g.tick,n,p.x,p.y,p.z]);crush(p,n)}
    const send=(target,name,values)=>target.dispatchEvent(Object.assign(new Event(name),values))
    const act=([at,id,x,y])=>{
      if(id==='turn'){
        send(canvas,'mousedown',{button:2,clientX:0,clientY:0})
        send(document,'mousemove',{movementX:x,movementY:y,clientX:x,clientY:y})
        send(window,'mouseup',{button:2})
      } else if(id==='attack')send(x?canvas:window,x?'mousedown':'mouseup',{button:0})
      else window.dispatchEvent(new KeyboardEvent(x?'keydown':'keyup',{code:id,cancelable:true}))
      log.actions.push([g.tick+1,id,x,y])
    }
    const present=session.presentStep.bind(session),frame=session.frame.bind(session)
    const tasks=window.exportsInFlight=[]
    session.presentStep=()=>{
      present()
      const a=g.actors[0]
      log.samples.push([g.tick,a.x,a.y,a.z,a.yaw,a.pitch,a.hp,a.xp,a.charge,a.armor,a.kills,a.stepCooldown])
      for(const e of g.events)if(!e.actor||e.source===0||e.type==='chime'||e.type==='shatter')log.events.push([g.tick,e])
      while(inputs.length&&inputs[0][0]<=g.tick+1)act(inputs.shift())
    }
    let last=performance.now()
    session.frame=dt=>{
      frame(dt)
      const t=performance.now()
      log.frames.push(t-last)
      last=t
      const light=session.world.assets.light
      if(g.tick%4===0&&log.meter.at(-1)?.[0]!==g.tick)log.meter.push([g.tick,__debug.stats().exposure??1])
      if(light.lamps.length!==lamps) {
        lamps=light.lamps.length
        log.lampChanges.push({t:g.tick,lit:lamps,broken:light.lanterns?.fallen})
      }
      if(stills.length&&g.tick>=stills[0]){
        const wanted=stills.shift()
        log.stills.push([wanted,g.tick])
        tasks.push(new Promise(resolve=>canvas.toBlob(b=>resolve(URL.createObjectURL(b)),webp?'image/webp':'image/png',.91)))
      }
      if(g.tick>=end||g.done) {
        session.frame=frame
        session.presentStep=present
        if(crush)session.sound.crunch=crush
        if(tear)session.sound.rend=tear
        log.final=__debug.stats()
        log.done=true
      }
    }
  },{inputs,end,stills,webp:!!opts.webp})
  await page.waitForFunction(()=>window.pilotLog?.done||window.faults?.length,undefined,{timeout:17000+end*35})
  await check(page)
  if(movie)await storeClip(page,join(dir,name+'.webm'))
  const report=await page.evaluate(()=>pilotLog)
  console.log(name,report.events.map(([t,e])=>[t,e.type,e.actor,e.source,e.plaza]),report.stills)
  await writeFile(join(dir,name+'.json'),JSON.stringify({info,...report}))
  const urls=await page.evaluate(()=>Promise.all(window.exportsInFlight))
  for(const [i,url] of urls.entries()){
    await page.fetch(url,{saveAs:join(dir,name+'-'+report.stills[i][0]+(opts.webp?'.webp':'.png'))})
    await page.evaluate(url=>URL.revokeObjectURL(url),url)
  }
  if(camera){
    await page.keyboard.press('p')
    await page.waitForFunction(()=>document.querySelector('#camera-room.ready'),undefined,{timeout:22000})
    console.log(await page.snapshot())
  }else await page.goto('about:blank')
}

export const tolls = {
  574:[34,-38,161,-11,-31,174,-16,46],
  42:[60,0,149,-24,-38,164,212,21],
  3:[65,-36,190,-13,-33,204,-17,37],
}

// Run to the results screen at real speed. Face the original lane again
// after each respawn. Capture the last 104 s sparsely for a time-lapse.
// No player motion, simulation time, weather or game state is injected.
export async function lunarWatch(page,opts){
  const {dir,seed=25,stills=[1,18.65,38,60,128,149.3,164.77,178,193,199,203.4,207,210,215,220,225,230,235,240,245,251,260,265,270,275,280,285,288,292,298]}=opts
  const info=await launch(page,{...opts,seed})
  await page.keyboard.press('h')
  await page.evaluate(({stills,fps,pitch,yawOffset})=>{
    const g=session.game, a=g.actors[0],canvas=document.querySelector('#world')
    const record=window.witness={frames:[],events:[],visits:[],first:g.tick,start:performance.now()}
    const tasks=window.photos=[]
    const step=session.presentStep.bind(session),frame=session.frame.bind(session)
    session.presentStep=()=>{
      step()
      if(a.hp) {
        const k=session.controls.sensitivity*.0027
        const x=(g.entrance.yaw+yawOffset-a.yaw)/k,y=(a.pitch-pitch)/k
        if(Math.hypot(x,y)>.05){
          const send=(t,name,v)=>t.dispatchEvent(Object.assign(new Event(name),v))
          send(canvas,'mousedown',{button:2,clientX:0,clientY:0})
          send(document,'mousemove',{movementX:x,movementY:y,clientX:x,clientY:y})
          send(window,'mouseup',{button:2})
        }
      }
      for(const event of g.events)if(!event.actor||event.type==='shatter')record.events.push([g.tick,event])
      if(g.tick%60===0)record.visits.push([g.tick,a.hp,a.deaths,a.x,a.z,a.yaw,a.pitch])
    }
    const chunks=[]
    let rec,stream
    session.frame=delta=>{
      frame(delta)
      if(stills.length&&g.tick>=Math.round(stills[0]*60)){
        const target=stills.shift()
        record.frames.push({target,tick:g.tick,yaw:a.yaw,pitch:a.pitch,quality:__debug.stats().quality,exposure:__debug.stats().exposure,x:a.x,z:a.z,hp:a.hp})
        tasks.push(new Promise(resolve=>canvas.toBlob(b=>resolve(URL.createObjectURL(b)))))
      }
      if(g.tick>=196*60&&!rec&&fps){
        stream=canvas.captureStream(fps)
        rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8',videoBitsPerSecond:6800000})
        rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
        rec.onstop=()=>{
          record.url=URL.createObjectURL(new Blob(chunks,{type:rec.mimeType}))
          for(const track of stream.getTracks())track.stop()
          record.done=true
        }
        record.movieStart=g.tick
        rec.start(2000)
      }
      if(g.done) {
        session.frame=frame
        session.presentStep=step
        record.last=g.tick
        record.ms=performance.now()-record.start
        if(rec)rec.stop()
        else record.done=true
      }
    }
  },{stills,fps:opts.fps??5,pitch:opts.pitch??-.15,yawOffset:opts.yawOffset??0})
  for (const limit of [2450,5450,8450,11450,14450,17450,18000]){
    await page.waitForFunction(n=>window.witness?.done||window.witness?.visits?.at(-1)?.[0]>=n||window.faults?.length,limit,{timeout:95000})
    console.log(await page.evaluate(()=>[window.witness?.visits?.at(-1),window.faults?.slice(0,2)]))
    const urls=await page.evaluate(()=>Promise.all(window.photos))
    while (urls.length>0) {
      const url=urls.shift()
      if(!url)continue
      const target=await page.evaluate(url=>Promise.all(photos).then(list=>witness.frames[list.indexOf(url)]?.target),url)
      await page.fetch(url,{saveAs:join(dir,'t'+target+'.png')})
      await page.evaluate(url=>Promise.all(photos).then(list=>{photos[list.indexOf(url)]=null; URL.revokeObjectURL(url)}),url)
    }
    await check(page)
  }
  await page.waitForFunction(()=>window.witness?.done)
  const {url,...data}=await page.evaluate(()=>witness)
  if(url)await page.fetch(url,{saveAs:join(dir,'watch.webm'),timeout:60000})
  await writeFile(join(dir,'report.json'),JSON.stringify({info,...data},null,2))
  await page.snapshot()
  await page.screenshot({path:join(dir,'results.png')})
  console.log({ms:data.ms,last:data.last,frames:data.frames.length})
  if(!opts.stay)await page.goto('about:blank')
}
export async function bell(page,opts){
  const {seed=574,jump=false}=opts
  const [steps,side,release,x,y,ring,u,v]=tolls[seed]
  const cross=side>0?'KeyD':'KeyA'
  const inputs=[
    [30,'KeyW',true],[30+steps,'KeyW',false],
    ...(side?[[30+steps,cross,true],[30+steps+Math.abs(side),cross,false]]:[]),
    [release-45,'turn',x,y],[release-45,'attack',true],[release,'attack',false],
    [ring+21,'attack',true],[release+28,'turn',u,v],
    ...(jump?[[ring+43,'Space',true],[ring+45,'Space',false]]:[]),
    [ring+66,'attack',false],[ring+92,'KeyW',true],[ring+93,'KeyQ',true],[ring+94,'KeyQ',false],[ring+95,'KeyW',false]
  ]
  await actions(page,{...opts,seed,name:opts.name??('chime-'+seed+(jump?'-jump':'')),
    inputs,end:ring+168,stills:opts.stills??[-1,7,23,42,57,66,70,76,87,95,103,121,150].map(n=>n+ring)})
}

export async function retake(page,opts) {
  const save=name=>page.screenshot({path:join(opts.dir,name+'.png')})
  const log=[]
  const state=async id=>{
    const value=await page.evaluate(()=>{
      const s=__debug.stats()
      return {state:s.state,source:__debug.game.tick,role:s.role,scenes:s.scenes,
        xp:__debug.game.actors[0].xp,hp:__debug.game.actors[0].hp,practice:s.practice,
        inputs:session.recording?.ticks,gl:document.querySelector('#world').getContext('webgl2').getError()}
    })
    log.push({id,...value})
    console.log(id,value)
    return value
  }
  const ready=phase=>page.waitForFunction(p=>__debug.stats().practice?.phase===p||__debug.stats().practice?.phase==='failed',phase,{timeout:25000})
  await bell(page,{...opts,camera:true,stills:[],movie:false})
  await page.waitForFunction(()=>document.querySelector('#camera-room.ready'))
  const before=await state('before')
  const snap=await page.snapshot()
  if(!snap.includes('重打'))throw Error(snap)
  await page.evaluate(()=>{const s=document.querySelector('input[aria-label=回看时间]');s.value='213';s.dispatchEvent(new Event('input',{bubbles:true}))})
  await page.waitForFunction(()=>document.querySelector('#camera-room output').textContent.includes('-'))
  await save('selected')
  await page.keyboard.press('r')
  await ready('armed')
  await save('armed')
  const armed=await state('armed')
  if(armed.practice.phase!=='armed'||armed.practice.tick!==213)throw Error('Could not restore selected frame')
  await page.keyboard.press('Space')
  await page.waitForFunction(()=>__debug.stats().practice.tick>=235)
  await page.mouse.click(884,531,{label:'重打时凌空放箭'})
  await page.waitForFunction(()=>__debug.stats().practice.tick>=248)
  await save('jump')
  await ready('done')
  await state('complete')
  await save('result')
  await page.keyboard.press('p')
  await page.waitForFunction(()=>document.querySelector('#camera-room.ready'),undefined,{timeout:20000})
  await state('film')
  await save('second-film')
  await page.keyboard.press('p')
  await ready('done')
  await page.keyboard.press('r')
  await ready('armed')
  await state('armed twice')
  await page.keyboard.down('w')
  await page.waitForFunction(()=>__debug.stats().practice.tick>231)
  await page.keyboard.up('w')
  await page.keyboard.press('Escape')
  await ready('paused')
  await save('paused')
  await state('paused')
  const panel=await page.snapshot()
  const ref=panel.split('\n').find(s=>s.includes('返回原局'))?.match(/@\d+/)?.[0]
  if(!ref)throw Error(panel)
  await page.click(ref)
  await page.waitForFunction(()=>__debug.stats().state==='playing')
  const returned=await state('returned')
  if(log.slice(0,-1).some(v=>v.source!==before.source)||returned.scenes!==1||
     returned.source<before.source||returned.source>before.source+90)throw Error('Original session disrupted')
  await save('returned')
  await check(page)
  await writeFile(join(opts.dir,'practice.json'),JSON.stringify(log,null,2))
  await page.goto('about:blank')
}

async function clickNamed(page,name){
  const snap=await page.snapshot()
  const ref=snap.split('\n').find(s=>s.includes('button[')&&s.includes(name))?.match(/@\d+/)?.[0]
  if(!ref)throw Error('Missing '+name+'\n'+snap)
  await page.click(ref)
}

export async function playDrill(page,{dir,id}){
  const title={crossing:'踏风折返',vault:'越过钟波',parry:'刀锋还箭',wall:'借壁转向',lantern:'一箭熄灯'}[id]
  const capture=label=>page.screenshot({path:join(dir,id+'-'+label+'.png')})
  await clickNamed(page,title)
  await page.waitForFunction(()=>['armed','failed'].includes(document.querySelector('#practice')?.dataset.phase),undefined,{timeout:30000})
  const current=await page.snapshot()
  if(!current.includes('看示范'))throw Error(current)
  await capture('ready')
  if(id==='lantern') {
    await page.mouse.down({button:'left',label:'稳住准星拉满弓'})
    await page.waitForFunction(()=>Number(document.querySelector('.practice-ribbon span')?.innerText.split(' ')[0])<2.84)
    await page.mouse.up({button:'left',label:'射向巷尾灯罩'})
  } else if(id==='wall') {
    await page.keyboard.down('w')
    await page.keyboard.press('Space')
    await page.keyboard.up('w')
  } else if(id==='parry') {
    await clickNamed(page,'挥刀接手')
  } else if(id==='vault'){
    // A single normal jump, releasing the held draw near its apex.
    await page.mouse.down({button:'left',label:'接过弓手的弓弦'})
    await page.keyboard.press('Space')
    await page.waitForFunction(()=>Number(document.querySelector('.practice-ribbon span')?.innerText.split(' ')[0])<2.37)
    await page.mouse.up({button:'left',label:'越过光幕放箭'})
  } else {
    await page.keyboard.down('a')
    await page.keyboard.press('q')
    await page.keyboard.up('a')
    await page.waitForFunction(()=>Number(document.querySelector('.practice-ribbon span')?.innerText.split(' ')[0])<2.46)
    await page.keyboard.press('Space')
    await page.waitForFunction(()=>Number(document.querySelector('.practice-ribbon span')?.innerText.split(' ')[0])<2.16)
    await page.keyboard.down('d')
    await page.keyboard.press('q')
    await page.keyboard.up('d')
  }
  await page.waitForFunction(()=>document.querySelector('#practice')?.dataset.phase==='done',undefined,{timeout:18000})
  const result=await page.snapshot()
  const summary=await page.evaluate(()=>document.querySelector('.practice-card').innerText)
  console.log({title,complete:result.includes('演练成功'),summary})
  await capture('result')
  await clickNamed(page,'返回演练')
  await page.waitForFunction(()=>document.querySelector('.drill-list'))
  return result.includes('演练成功')
}

export async function dojo(page,opts){
  await mkdir(opts.dir,{recursive:true})
  const width=opts.width??1440, height=opts.height??Math.round(width*9/16)
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  await page.goto(opts.url??('http://localhost:'+(opts.port??5175)+'/?seed=574'))
  const initial=await page.snapshot()
  if(!initial.includes('战技演练'))throw Error(initial)
  if(!opts.url)await page.evaluate(observe)
  await page.screenshot({path:join(opts.dir,'home.png')})
  await clickNamed(page,'战技演练')
  const loaded=()=>page.evaluate(async()=>{
    const root=document.querySelector('#panel')
    await Promise.all(root.getAnimations().map(a=>a.finished))
    await Promise.all([...root.querySelectorAll('img')].map(i=>i.decode()))
  })
  await loaded()
  await page.screenshot({path:join(opts.dir,'entry.png')})
  const status={}
  for(const id of opts.drills??['parry','vault','crossing','wall','lantern']){
    await loaded()
    status[id]=await playDrill(page,{...opts,id})
  }
  await loaded()
  await page.screenshot({path:join(opts.dir,'menu.png')})
  if(!opts.url)await check(page)
  await writeFile(join(opts.dir,'drills.json'),JSON.stringify(status))
  await page.goto('about:blank')
}
