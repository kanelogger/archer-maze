// Dedicated ego-lite QA page. The outer round owns the task space.
// Run from ego-browser nodejs with an absolute path to this module, e.g.
// await audit(page,{ root: '/absolute/path/to/evidence', port: 5217 })
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { pickRole } from './pick-role.mjs'

export async function audit(page,{
  root, port=5217, width=1920, roles=['archer','assassin'],
  runs=['stills','measure','video'], duration=15, videoSeconds=20, seed=1,
}){
  if(!isAbsolute(root) || !Number.isInteger(port))throw Error('Expected absolute path and local port')
  const modes=new Set(runs)
  const out=file=>resolve(root,file)
  const log=(name,data)=>writeFile(out(name+'.json'),JSON.stringify(data,null,2))
  const errors=[]
  await mkdir(root,{recursive:true})
  const screen= name=>page.screenshot({path:out(name+'.png')})
  const height=Math.round(width*9/16)
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  let started=false
  async function check(){
    if (!started)return
    const report=await page.evaluate(()=>({issues:window.issues,gl:document.querySelector('#world').getContext('webgl2').getError()}))
    if(!report.issues)throw Error('Game unexpectedly reloaded')
    errors.push(...report.issues)
    if(report.gl)errors.push('GL error '+report.gl)
    started=false
  }
async function start(seed, role, fixed = false) {
  await check()
  await page.goto('http://127.0.0.1:' + port + '/?seed=' + seed)
  await page.waitForFunction(() => window.__debug?.stats().state === 'home')
  await page.evaluate(async fixed => {
    window.issues=[]
    addEventListener('error',e=>window.issues.push(e.message))
    addEventListener('unhandledrejection',e=>window.issues.push(String(e.reason)))
    const error=console.error
    console.error=(...args)=>{window.issues.push(args.join(' ').slice(0,1600));error.apply(console,args)}
    // Silence ONLY this test page at the speaker output. Leave all game
    // mixing live, including HRTF and compression, for the recording tap.
    const soundPath='/src/audio/SoundEngine.ts'
    const source=performance.getEntriesByType('resource').find(r=>new URL(r.name).pathname===soundPath)
    const {SoundEngine}=await import(source?.name??soundPath)
    const prepare=SoundEngine.prototype.prepare
    SoundEngine.prototype.prepare=function(ctx){
      prepare.call(this,ctx)
      this.meter.disconnect(ctx.destination)
      const silent=ctx.createGain()
      silent.gain.value=0
      this.meter.connect(silent).connect(ctx.destination)
    }
    const path = '/src/scene/MatchSession.ts'
    const name = performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname === path).at(-1)?.name
    const { MatchSession } = await import(name || path)
    const proto = MatchSession.prototype, original = proto.frame
    window.until = 18
    proto.frame = function(dt) {
      window.session = this
      return original.call(this, !fixed || !this.ready ? dt : this.game.tick < window.until ? 1/60 : 0)
    }
  }, fixed)
  if (fixed && role === 'archer' && modes.has('menus')) await screen('title')
  started=true
  const snap=await page.snapshot()
  const ref=snap.split('\n').find(r=>r.includes('button[')&&r.includes('开始游戏'))?.match(/@\d+/)?.[0]
  if(!ref)throw Error(snap)
  await page.click(ref)
  if (fixed && role === 'archer' && modes.has('menus')) {
    await page.evaluate(()=>Promise.all(document.querySelector('#role-select').getAnimations().map(a=>a.finished)))
    await screen('classes')
  }
  const at = performance.now()
  await pickRole(page,role)
  await page.waitForFunction(() => window.__debug?.game?.tick >= 10 && !!window.session, undefined, {timeout:22000})
  const ms = performance.now() - at
  const details = await page.evaluate(() => {
    const canvas = document.querySelector('#world')
    const gl = canvas.getContext('webgl2')
    const ext = gl.getExtension('WEBGL_debug_renderer_info')
    return { ...__debug.stats(), userAgent: navigator.userAgent,
      gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL), aa: gl.getParameter(gl.SAMPLES),
      timer: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')) }
  })
  if(details.width!==width||details.height!==height) throw Error('Incorrect render size '+JSON.stringify(details))
  console.log({ seed, role, ms, gpu: details.gpu, aa: details.aa, timer: details.timer })
  return { ...details, startup: ms }
}

async function settle(steps = 0) {
  await page.evaluate(async steps => {
    window.until = __debug.game.tick + steps
    const frame = () => new Promise(requestAnimationFrame)
    while (__debug.game.tick < until) await frame()
    await frame(); await frame(); await frame()
  },steps)
}

async function stills(role) {
  const info = await start(42, role, true)
  const views = {}
  const snap = async (id, steps) => {
    await settle(steps)
    const key = role + '-' + id
    views[key] = await page.evaluate(() => ({ ...__debug.stats(), actor: {...__debug.game.actors[0]} }))
    await screen(key)
    console.log('still', key)
  }
  await settle(0)
  await snap('start', 5)
  if (modes.has('weather')) {
    for (const [name, seconds] of [['rain',18],['storm',18.67],['clear',80],['downpour',166]]) {
      await page.evaluate(t => {
        __debug.game.tick = window.until = Math.round(t * 60)
      }, seconds)
      await snap(name, 0)
    }
    if (!modes.has('stills')) return
    await page.evaluate(() => { __debug.game.tick = window.until = 23 })
  }
  await page.mouse.down({button:'left',label:'测试按住攻击'})
  await snap('weapon', role === 'archer' ? 46 : 6)
  await page.mouse.up({button:'left',label:'测试松开攻击'})
  if (role === 'archer') await snap('release', 6)
  await page.evaluate(() => {
    const g = __debug.game
    g.bots.update = () => new Map()
    g.arrows.length = g.crystals.length = g.orbs.length = 0
    const p = g.actors[0]
    window.place = (x, z, yaw, pitch, cast) => {
      const alive = { vx:0,vz:0,hp:5,invulnerable:0,respawn:0,charging:false,charge:0,cooldown:0 }
      Object.assign(p, alive, {x,z,yaw,pitch})
      session.controls.reset(p)
      for (const a of g.actors.slice(1)) {
        const [dx,dz,ang] = cast[a.id-1] || [7+a.id*3-x,6.75-z,0]
        Object.assign(a,alive,{x:x+dx,z:z+dz,yaw:ang??Math.PI,pitch:-.07})
      }
    }
    place(56.25,23.05,0,-.09,[[-1.15,1.74,Math.PI-.55],[0,1.74],[1.15,1.74,Math.PI+.55]])
  })
  await snap('faces', 40)
  await page.mouse.down({button:'left',label:'测试按住攻击'})
  await snap('close', role === 'archer' ? 43 : 6)
  await page.mouse.up({button:'left',label:'测试松开攻击'})
  if (role === 'archer') {
    await page.evaluate(() => place(56.25,23.05,0,-.44,[[0,2.75],[1.1,2.75],[-1.2,2.75]]))
    await snap('ground',32)
    await page.evaluate(() => place(56.25,23.05,0,-.1,Array.from({length:7},(_,i)=>[(i-3)*1.3,4.69,Math.PI+Math.atan2((i-3)*1.3,4.69)])))
    await snap('lineup', 32)
  }
  await page.evaluate(() => place(55.8,27.5,0,-.14,[[.86,3.1],[-1.6,2.77],[2.85,5.5]]))
  await snap('plaza', 37)
  await page.mouse.down({button:'left',label:'测试按住攻击'})
  await snap('attack',role === 'archer' ? 42 : 6)
  await page.mouse.up({button:'left',label:'测试松开攻击'})
  await snap('impact',role === 'archer' ? 7 : 3)
  await log(role + '-views',{ info,views })
}
async function live(role, record) {
  const info = await start(seed,role)
  const seconds = record ? videoSeconds : duration
  await page.waitForFunction(() => __debug.game.time >= .85)
  await page.evaluate(async ({record,seconds}) => {
    const { play } = await import('/scripts/qa/player-input.ts')
    if (record) {
      const track = session.sound.ctx.createMediaStreamDestination()
      // Capture the post-volume game bus. Keep playback local to the file
      // rather than waking the room during an unattended recording.
      session.sound.meter.connect(track)
      const stream = document.querySelector('#world').captureStream(60)
      stream.addTrack(track.stream.getAudioTracks()[0])
      const recorder = new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8,opus',videoBitsPerSecond:18000000,audioBitsPerSecond:192000})
      const chunks=[]
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data) }
      window.finish = () => new Promise(resolve => {
        recorder.onstop = () => {
          window.clip = new Blob(chunks)
          resolve(clip.size)
        }
        recorder.stop()
      })
      recorder.start(1000)
    }
    const trial = play(seconds)
    const frames = [], costs=[], calls=[], traces=[]
    const frame = session.frame.bind(session)
    session.frame = dt => {
      const start = performance.now()
      frame(dt)
      costs.push(performance.now()-start)
    }
    let prev
    const tick = t => {
      if (prev) frames.push(t-prev)
      prev=t
      if (frames.length%8===0) calls.push(__debug.stats().drawCalls)
      if (frames.length%30===0) {
        const p = __debug.game.actors[0]
        traces.push([__debug.game.tick,p.x,p.z,p.yaw,p.hp,session.view.distance])
      }
      if (trial.report().running) requestAnimationFrame(tick)
      else window.run = { report:trial.report(),frames,costs,calls,traces,stats:__debug.stats() }
    }
    requestAnimationFrame(tick)
  }, {record,seconds})
  await page.waitForFunction(()=>!!window.run,undefined,{ timeout: seconds*1600+10000 })
  const r = await page.evaluate(() => window.run)
  const dist = list => {
    const s = [...list].sort((a,b)=>a-b)
    const by = p=>+s[Math.floor(p * (s.length-1))].toFixed(3)
    return { mean:list.reduce((a,b)=>a+b)/list.length,p50:by(.5),p95:by(.95),p99:by(.99),max:by(1) }
  }
  const intervals = dist(r.frames)
  const summary = { fps:1000/intervals.mean, intervals, frames:r.frames.length,over33:r.frames.filter(v=>v>33.4).length,
    cpu:dist(r.costs),draws:dist(r.calls),...r.report }
  console.log(record?'recording':'measure',summary)
  const name=role+(record?'-record':'-measure')
  await log(name,{summary,info,...r})
  if (record) {
    const {size,url}=await page.evaluate(async()=>{
      const size=await finish()
      return {size,url:URL.createObjectURL(clip)}
    })
    await page.fetch(url,{saveAs:out(role+'.webm'),timeout:30000})
    await page.evaluate(url=>URL.revokeObjectURL(url),url)
    if(!size || (await stat(out(role+'.webm'))).size!==size)throw Error('Incomplete video')
  }
}
async function bell(role) {
  await start(42, role, true)
  const expected = await page.evaluate(role => {
    const g=__debug.game
    const boss=g.chimes.plates.find(p => p.plaza===1 && Math.abs(p.yaw) > 3) ?? g.chimes.plates[0]
    const yaw=boss.yaw+Math.PI
    const dx=Math.sin(yaw),dz=Math.cos(yaw)
    const range=role==='archer'?7.1:2.56
    const p=g.actors[0]
    g.bots.update=()=>new Map()
    g.orbs.length=g.crystals.length=g.arrows.length=0
    for (const a of g.actors.slice(1)) Object.assign(a,{x:7+a.id*3,z:6.75})
    Object.assign(p,{x:boss.x-dx*range-dz*.86,z:boss.z-dz*range+dx*.86,yaw,pitch:role==='archer'?-.107:-.21})
    session.controls.reset(p)
    window.bellEvents=[]
    const step=g.step.bind(g)
    g.step=cmd=>{step(cmd); for (const e of g.events) if(!e.actor) window.bellEvents.push({ ...e,tick:g.tick }) }
    return boss
  },role)
  const snap=async (id,n)=>{await settle(n); await screen(role+'-gong-'+id)}
  await snap('approach',38)
  await page.mouse.down({button:'left',label:'测试按住攻击'})
  await snap('aim',role==='archer'?44:4)
  await page.mouse.up({button:'left',label:'测试松开攻击'})
  await snap('contact',role==='archer'?12:3)
  await snap('burst',19)
  await snap('scatter',29)
  const result=await page.evaluate(()=>({events:window.bellEvents, channels:session.sound.stats(), gems:__debug.game.crystals}))
  await log(role+'-bell',{expected,result})
  console.log(expected,result.events)
  if (!result.events.some(e=>e.type==='chime')) throw Error('The plate did not sound')
}
// Combat poses use the ordinary fixed step and DOM inputs. Only the
// incoming test arrow and starting positions are supplied by the scene.
async function counter() {
  await start(42,'assassin',true)
  await settle(0)
  const setup=await page.evaluate(()=>{
    const g=__debug.game
    g.bots.update=()=>new Map()
    g.arrows.length=g.orbs.length=g.crystals.length=0
    const [p,q]=g.actors
    const plaza=g.maze.plazas[1],x=(plaza%19+.5)*4.5,z=(Math.floor(plaza/19)+.5)*4.5
    Object.assign(p,{x,z:z-1,yaw:0,pitch:-.18,vx:0,vz:0})
    Object.assign(q,{x,z:z+4.5,yaw:Math.PI,pitch:0,vx:0,vz:0,hp:5,invulnerable:0})
    for (const a of g.actors.slice(2)) Object.assign(a,{x:8+a.id*2,z:6.75})
    session.controls.reset(p)
    return {x,z}
  })
  await settle(30)
  await page.evaluate(()=>{
    const g=__debug.game
    const [p]=g.actors
    g.arrows.push({id:9167,owner:1,x:p.x,y:1.36,z:p.z+3.402,
      age:.15,damage:2,charged:true,velocity:{x:0,y:.46,z:-36}})
  })
  await page.mouse.down({button:'left',label:'迎箭挥动双刀'})
  await settle(5)
  await page.mouse.up({button:'left',label:'松手核对弹反'})
  await screen('deflection')
  await settle(5)
  await screen('returned')
  await settle(12)
  const exchanged=await page.evaluate(()=>{
    const [p,q]=__debug.game.actors
    return { deflected:__debug.game.history.deflections,hit:__debug.game.history.returnHits, own:p.hp,rival:q.hp }
  })
  await page.keyboard.down('d')
  await page.keyboard.press('Space')
  await settle(7)
  await screen('advance')
  await settle(6)
  await page.keyboard.up('d')
  const after=await page.evaluate(()=>{
    const p=__debug.game.actors[0]
    return {x:p.x,z:p.z,cooldown:p.stepCooldown}
  })
  await page.keyboard.press('h')
  await settle(1)
  await screen('clear')
  await page.keyboard.down('m')
  await settle(2)
  await screen('map')
  await page.keyboard.up('m')
  await page.keyboard.press('h')
  await settle(2)
  const distance=Math.hypot(setup.x-after.x,setup.z-1-after.z)
  const results={setup,exchanged,after,distance}
  await log('footing',results)
  if(modes.has('parryMovie')){
    await settle(110)
    await exportHighlight('reversal','反击')
  }
  if(Math.abs(distance-2.83)>.02||exchanged.deflected!==1||exchanged.hit!==1||
     exchanged.own!==5||exchanged.rival!==4)throw Error(JSON.stringify(results))
}
async function timber(){
  await start(42,'archer',true)
  await settle(0)
  const gate=await page.evaluate(()=>{
    const g=__debug.game
    g.bots.update=()=>new Map()
    g.arrows.length=g.orbs.length=g.crystals.length=0
    const f=session.world.assets.remains.gates.find(f=>{
      if(!f.detailed)return false
      const back=f.point(0,1,5)
      return g.maze.walls[19*Math.floor(back.z/4.5)+Math.floor(back.x/4.5)]===1
    }) || session.world.assets.remains.gates[0]
    const p=g.actors[0]
    window.gateFace=f
    Object.assign(p,f.point(.13,1,3.76),{yaw:f.yaw+Math.PI,pitch:-.05})
    for (const a of g.actors.slice(1)) Object.assign(a,{x:8+a.id*2,z:6.75})
    session.controls.reset(p)
    return f.point(0,1,.13)
  })
  await settle(33)
  await page.mouse.down({button:'left',label:'正对城门拉弓'})
  await settle(42)
  await screen('gate-aim')
  await page.mouse.up({button:'left',label:'射击橡木门板'})
  await settle(11)
  await screen('gate-strike')
  await settle(54)
  const embedded=await page.evaluate(()=>session.world.assets.remains.pieces.map(p=>({stuck:p.stuck,x:p.a.p.x,y:p.a.p.y,z:p.a.p.z})))
  await screen('gate-arrow')
  await log('timber',{gate,embedded})
  if(!embedded.some(p=>p.stuck))throw Error('No retained shaft on oak')
  if(!modes.has('metal'))return
  await page.mouse.down({button:'left',label:'沿原射线再拉弓'})
  await settle(41)
  await page.mouse.up({button:'left',label:'撞落之前的木箭'})
  await settle(17)
  await screen('gate-dislodged')
  await page.evaluate(()=>{
    const p=__debug.game.actors[0],f=window.gateFace
    Object.assign(p,f.point(.72,1,3.76),{yaw:f.yaw+Math.PI,pitch:-.066})
    session.controls.reset(p)
  })
  await settle(58)
  await page.mouse.down({button:'left',label:'瞄准右门铁箍'})
  await settle(45)
  await screen('gate-iron')
  await page.mouse.up({button:'left',label:'检验铁箍碎箭'})
  await settle(7)
  await screen('gate-sparks')
  await settle(120)
  await screen('gate-remains')
  const state=await page.evaluate(()=>{
    const p=session.world.assets.remains
    return {scars:p.scars.map(c=>({surface:c.surface,site:c.site,energy:c.energy})),pieces:p.pieces.map(q=>({stuck:q.stuck,quiet:q.asleep,tip:q.a.p}))}
  })
  await log('impact-history',state)
  if(state.scars.map(s=>s.surface).join(',')!=='oak,oak,iron' || state.pieces.filter(p=>p.stuck).length!==1)
    throw Error(JSON.stringify(state))

}
// One stationary visitor, at a measured standoff from genuine fixtures.

async function exportHighlight(label,head) {
  const tick=await page.evaluate(()=>__debug.game.tick)
  await page.keyboard.press('p')
  await page.waitForFunction(()=>document.querySelector('#camera-room.ready'),undefined,{timeout:22000})
  async function button(name){
    const snapshot=await page.snapshot()
    const ref=snapshot.split('\n').find(r=>r.includes('button[')&&r.includes('="'+name+'"'))?.match(/@\d+/)?.[0]
    if(!ref)throw Error(snapshot)
    return ref
  }
  await page.click(await button('本局高光'))
  await page.waitForFunction(()=>document.querySelector('[data-cam=story]')?.ariaPressed==='true')
  await screen(label+'-movement')
  const report=await page.evaluate(()=>({
    playback:document.querySelector('.camera-title b').textContent,
    mark:session.reel.best?.mark,
    current:__debug.game.tick,
    range:[+document.querySelector('.cam-rail input').min,+document.querySelector('.cam-rail input').max],
  }))
  if(head && !report.playback.includes(head))throw Error('Wrong moment '+JSON.stringify(report))
  const exportButton=await button('导出片段')
  const request=page.waitForEvent('download',{timeout:60000})
  await page.click(exportButton)
  const download=await request
  const ext=download.suggestedFilename().split('.').at(-1)
  const file=out(label+'-story.'+ext)
  await download.saveAs(file)
  await page.click(await button('最近片段'))
  await page.waitForFunction(()=>document.querySelector('.camera-title b')?.textContent==='回看摄影')
  await page.keyboard.press('p')
  await page.waitForFunction(()=>__debug.stats().state==='playing')
  if(tick!==(await page.evaluate(()=>__debug.game.tick)))throw Error('Recording changed the match')
  await log(label+'-scene',{...report,file,bytes:(await stat(file)).size,back:await page.evaluate(()=>__debug.stats())})
  console.log(label,report,file)
}

async function shotAtBell(){
  await start(42,'archer',true)
  await settle()
  const setup=await page.evaluate(()=>{
    const g=__debug.game
    const boss=g.chimes.plates.find(p=>p.plaza===1 && Math.abs(p.yaw)>3)
    const yaw=boss.yaw+Math.PI
    const dx=Math.sin(yaw),dz=Math.cos(yaw)
    const [p,q]=g.actors
    g.orbs.length=g.crystals.length=g.arrows.length=0
    for(const a of g.actors.slice(2))Object.assign(a,{x:7+a.id*3,z:6.75})
    Object.assign(p,{x:boss.x-dx*7.1-dz*.86,z:boss.z-dz*7.1+dx*.86,yaw,pitch:-.107})
    const i=g.maze.plazas[1],cx=(i%19+.5)*4.5,cz=(Math.floor(i/19)+.5)*4.5
    Object.assign(q,{x:cx+4.77,z:cz-.73,yaw:-1.24,pitch:-.12})
    session.controls.reset(p)
    window.moves=[]
    g.bots.update=()=>{
      const elapsed=g.tick-g.chimes.last[1]
      if(elapsed<16||elapsed>130)return new Map()
      const x=cx+1.73-q.x,z=cz+1.22-q.z, r=Math.hypot(x,z)
      const approach={move:r>.22?{x:x/r,z:z/r}:{x:0,z:0},yaw:Math.atan2(x,z),pitch:-.18,draw:false,release:false}
      return new Map([[q.id,approach]])
    }
    const step=g.step.bind(g)
    g.step=cmd=>{step(cmd);for(const e of g.events)if(e.actor<2)window.moves.push({...e,tick:g.tick})}
    return {boss,runner:q.role}
  })
  await settle(48)
  await page.mouse.down({button:'left',label:'展示满蓄开弓'})
  await settle(53)
  await page.mouse.up({button:'left',label:'射击广场铜锣'})
  await settle(12)
  await screen('peal-hit')
  await settle(25)
  await screen('peal-air')
  await settle(21)
  await screen('peal-run')
  await settle(68)
  const result=await page.evaluate(()=>({
    players:__debug.game.actors.slice(0,2).map(a=>a.xp),
    award:session.reel.best?.mark,events:moves,fragments:session.world.assets.remains.pieces.length,
  }))
  await log('peal',{setup,result})
  if(!result.award||result.fragments<1||!result.events.some(e=>e.type==='chime'))throw Error(JSON.stringify(result))
  await exportHighlight('peal','鸣钟')
}

async function resonance(){
  await start(42,'archer',true)
  await settle()
  await page.evaluate(async()=>{
    const g=__debug.game,p=g.actors[0]
    const i=g.maze.plazas[1]
    const x=(i%19+.5)*4.5,z=(Math.floor(i/19)+.5)*4.5
    g.bots.update=()=>new Map()
    Object.assign(p,{x:x-.39,z:z-4.96,yaw:0,pitch:-.187})
    for(const a of g.actors.slice(1))Object.assign(a,{x:7+a.id*3,z:6.75})
    g.crystals.length=g.orbs.length=g.arrows.length=0
    for (let j=0;j<3;j++)g.crystals.push({id:520+j,x:x-.022*j,z:z+1.28+j*1.62,age:1,value:1,natural:true})
    session.controls.reset(p)
    window.gemSteps=[]
    const step=g.step.bind(g)
    g.step=cmd=>{step(cmd);if(g.arrows.length||g.events.length||g.crystals.some(c=>c.pull)){
      gemSteps.push({tick:g.tick,arrow:g.arrows.map(a=>({...a})),gems:g.crystals.slice(0,3).map(c=>({...c})),events:g.events.slice()})
    }}
  })
  await settle(35)
  await page.mouse.down({button:'left',label:'对准远方水晶拉弓'})
  await settle(44)
  await screen('recall-aim')
  await page.mouse.up({button:'left',label:'让满蓄箭穿晶'})
  await settle(10)
  await screen('recall-pass')
  await settle(11)
  await screen('recall-tow')
  await settle(28)
  await screen('recall-catch')
  const result=await page.evaluate(()=>({xp:__debug.game.actors[0].xp,steps:window.gemSteps}))
  await log('tether',result)
  if(result.xp<=10||!result.steps.some(s=>s.gems.some(c=>c.pull)))throw Error('No crystal recall')
}

async function thunder(){
  await start(42,'archer',true)
  await settle()
  const place=await page.evaluate(()=>{
    const g=__debug.game,p=g.actors[0]
    g.bots.update=()=>new Map()
    const i=g.maze.plazas[1]
    const x=(i%19+.5)*4.5,z=(Math.floor(i/19)+.5)*4.5
    Object.assign(p,{x:x+4.4,z:z-4.4,yaw:-.67,pitch:.12})
    session.controls.reset(p)
    return {x,z,yaw:p.yaw}
  })
  await page.keyboard.press('h')
  await settle(38)
  for (const [id,t] of [['before',18.5],['peak',18.67],['fork',18.75],['after',19.6]]) {
    await page.evaluate(t=>window.until=__debug.game.tick=Math.round(t*60),t)
    await settle()
    await screen('thunder-'+id)
  }
  await log('thunder',place)
}

async function tour() {
  await start(42,'archer',true)
  const sites = await page.evaluate(() => {
    const g = __debug.game
    g.bots.update=()=>new Map()
    g.orbs.length=g.crystals.length=g.arrows.length=0
    for (const a of g.actors.slice(1)) Object.assign(a,{x:7+a.id*3,z:6.75})
    window.arrive = ({x,z,yaw},d,angle,pitch) => {
      const p=g.actors[0], y=yaw+Math.PI+angle
      Object.assign(p,{x:x-d*Math.sin(y),z:z-d*Math.cos(y),yaw:y,pitch})
      session.controls.reset(p)
      return p
    }
    const gates=session.scene.getMeshByName('vault gates')
    const restore=gates.thinInstanceCount
    const items=gates.thinInstanceGetWorldMatrices().map(m=>({
      x:m.m[12],z:m.m[14],yaw:Math.atan2(m.m[8],m.m[10]),
    }))
    gates.thinInstanceCount=restore
    return {gates:items,plates:g.chimes.plates}
  })
  const shots=[]
  const snap=async(name,site,d,angle,pitch)=>{
    if(!site) return
    await page.evaluate(args=>arrive(...args), [site,d,angle,pitch])
    await settle(34)
    await screen('tour-'+name)
    shots.push({name,site,stats:await page.evaluate(()=>__debug.stats())})
  }
  await snap('gate',sites.gates[0],2.88,0,-.055)
  await snap('jamb',sites.gates[0],1.79,-.47,-.05)
  await snap('lock',sites.gates[1] || sites.gates[0],3.52,.014,.033)
  await snap('brass',sites.plates[0],2.43,.21,-.131)
  for(let i=0;i<3;i++)await snap('plaza-'+i,sites.plates.find(g=>g.plaza===i),7.3,0,.093)
  await log('tour',{sites,shots})
}
try {
  if (modes.has('showcase'))await shotAtBell()
  if (modes.has('resonance'))await resonance()
  if (modes.has('thunder'))await thunder()
  if (modes.has('tour')) await tour()
  if (modes.has('counter')||modes.has('parryMovie')) await counter()
  if (modes.has('timber')||modes.has('metal')) await timber()
  for (const role of roles) {
    if (modes.has('stills') || modes.has('weather')) await stills(role)
    if (modes.has('measure')) await live(role,false)
    if (modes.has('video')) await live(role,true)
    if (modes.has('bell')) await bell(role)
  }
  await check()
  if (errors.length) throw Error('Console errors: '+errors.length)
} catch (error) {
  console.log(await page.evaluate(()=>window.__debug?.stats()))
  await screen('failure').catch(()=>{})
  throw error
} finally {
  await log('errors',errors)
  if(!errors.length)await page.goto('about:blank')
}
}
