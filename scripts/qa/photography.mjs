// Helpers for ego-lite in the same task space as courtyard.mjs. All shots
// and exports are initiated via the real replay room, never a dev renderer.
import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { bell, crossing, launch } from './courtyard.mjs'

async function button(page,name) {
  const snap=await page.snapshot()
  const row=snap.split('\n').find(r=>r.includes('button')&&r.includes(name))
  const ref=row?.match(/@\d+/)?.[0]
  if(!ref)throw Error('Missing '+name+'\n'+snap)
  return ref
}

async function press(page,name) {
  return page.click(await button(page,name))
}

const settle=page=>page.evaluate(async()=>{
  for(let i=0;i<3;i++)await new Promise(requestAnimationFrame)
})
const ready=page=>page.waitForFunction(()=>document.querySelector('#camera-room.ready'),undefined,{timeout:22000})

export async function inspect(page) {
  return page.evaluate(()=>{
    const {state,scenes,width,height,quality,qualityMode,renderScale}=__debug.stats()
    const g=__debug.game,p=g?.actors[0]
    const gl=document.querySelector('#world').getContext('webgl2')
    const light=window.session?.world?.assets?.light
    return {state,scenes,width,height,quality,qualityMode,renderScale,
      t:g?.tick,xp:p?.xp,hp:p?.hp,armor:p?.armor,deaths:p?.deaths,kills:p?.kills,
      errors:window.faults,gl:gl.getError(),lost:gl.isContextLost(),planar:light?.hasPool,
      textureLimit:gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS),limits:gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS),
      prepared:window.session?.ready,
      observers:window.session?.scene.onBeforeRenderObservable.observers.length,
      renderTargets:window.session?.scene.customRenderTargets.length,
      canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight]}
  })
}

export async function exportAsset(page,dir,name,kind) {
  await ready(page)
  const ref=await button(page,kind==='photo'?'保存照片':'导出片段')
  const download=page.waitForEvent('download',{timeout:120000})
  await page.click(ref)
  const saved=await download
  const file=saved.suggestedFilename(),ext=file.split('.').at(-1)
  if(!['png','webm','mp4'].includes(ext))throw Error(file)
  const output=join(dir,name+'.'+ext)
  await saved.saveAs(output)
  console.log(name,file,await inspect(page))
  return output
}

export async function position(page,tick) {
  await ready(page)
  const snap=await page.snapshot()
  if(!snap.includes('回看时间'))throw Error(snap)
  await page.evaluate(n=>{
    const input=document.querySelector('input[aria-label=回看时间]')
    if(n>Number(input.max) || n<Number(input.min))throw Error('Frame outside reel '+n)
    input.value=String(n)
    input.dispatchEvent(new Event('input',{bubbles:true}))
  },tick)
  await settle(page)
}

export async function photograph(page, opts) {
  const {dir,shot='bell',tick,role='archer'}=opts
  if(shot==='bell')await bell(page,{...opts,stills:[],movie:false,camera:true})
  else if(shot==='crossing')await crossing(page,{...opts,role,seed:574,camera:true})
  await ready(page)
  const key=shot+(opts.jump?'-jump':'')+'-'+role
  if(tick!==undefined)await position(page,tick)
  await page.screenshot({path:join(dir,key+'-rail.png')})
  if(opts.photo)await exportAsset(page,dir,key+'-photo','photo')
  const preset=opts.preset??'自动运镜'
  await press(page,preset)
  await settle(page)
  if(opts.movie!==false)await exportAsset(page,dir,key+'-film','film')
  await page.keyboard.press('p')
  await page.waitForFunction(()=>__debug.stats().state==='playing')
  console.log('back',await inspect(page))
  await page.goto('about:blank')
}

export async function presets(page,opts) {
  const {dir}=opts
  const log=[]
  const sample=async id=>{
    const state=await inspect(page)
    console.log(id,state)
    log.push({id,...state})
    if(state.lost||state.gl||state.errors.length)throw Error(JSON.stringify(state))
    await page.screenshot({path:join(dir,id+'.png')})
    await writeFile(join(dir,'quality.json'),JSON.stringify(log,null,2))
    return state
  }
  const escape=async()=>{
    await page.keyboard.press('Escape')
    await page.waitForFunction(()=>__debug.stats().state==='paused')
    if(!(await page.snapshot()).includes('画质'))throw Error('Missing quality selector')
  }
  const resume=async()=>{
    await press(page,'继续游戏')
    await page.waitForFunction(()=>__debug.stats().state==='playing')
    const tick=await page.evaluate(()=>__debug.game.tick)
    await page.waitForFunction(t=>__debug.game.tick>t+32,tick)
  }
  await launch(page,{...opts,seed:574,role:'assassin'})
  await page.waitForFunction(()=>__debug.game.tick>=90)
  const original=(await inspect(page)).qualityMode
  await sample('start')
  try {
    for(const mode of opts.modes??['balanced','performance','high','auto']){
      await escape()
      await page.selectOption('#quality',mode)
      await settle(page)
      await sample(mode+'-pause')
      await resume()
      const live=await sample(mode+'-live')
      if(live.qualityMode!==mode || live.scenes!==1)throw Error('Quality transition failed')
      if(mode!=='performance')continue
      await escape()
      await press(page,'增益图鉴')
      const guide=await page.snapshot()
      if(!guide.includes('翡翠之铠'))throw Error(guide)
      await page.keyboard.press('p')
      if((await inspect(page)).state!=='paused')throw Error('Guide leaked pause shortcut')
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>!document.querySelector('#codex[open]'))
      if(!(await page.snapshot()).includes('回看摄影'))throw Error('Not on pause panel')
      await page.keyboard.press('p')
      await ready(page)
      await sample('performance-film')
      await press(page,'导出片段')
      await page.waitForFunction(()=>document.querySelector('#camera-room.recording'))
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>__debug.stats().state==='paused')
      await settle(page)
      const closed=await sample('performance-cancelled')
      await resume()
      const after=await sample('performance-resumed')
      for(const m of [closed,after]){
        if(m.scenes!==1||m.canvas[0]!==live.canvas[0]||m.canvas[1]!==live.canvas[1])throw Error('Export leaked render scale')
      }
    }
  } finally {
    const s=await inspect(page)
    if(s.qualityMode!==original){
      if(s.state==='camera'){
        await page.keyboard.press('Escape')
        await page.waitForFunction(()=>__debug.stats().state==='paused')
      }else if(s.state==='playing')await escape()
      if((await page.snapshot()).includes('画质'))await page.selectOption('#quality',original)
    }
  }
  await page.goto('about:blank')
}

// Read the real camera scene in the render that drew the selected still.
// Calling toBlob in a later animation frame can return an empty swapchain.
export async function stills(page,folder,ticks,{webp=false}={}) {
  await mkdir(folder,{recursive:true})
  const snap=await page.snapshot()
  if(!snap.includes('回看时间'))throw Error(snap)
  await page.evaluate(async webp=>{
    const path='/src/scene/ReplayStage.ts'
    const url=performance.getEntriesByType('resource').findLast(r=>new URL(r.name).pathname===path)?.name??path
    const {ReplayStage}=await import(url)
    const proto=ReplayStage.prototype
    const render=proto.render
    window.finishStills=()=>{proto.render=render}
    proto.render=function(tick){
      render.call(this,tick)
      if(tick!==window.requestedImage)return
      window.requestedImage=null
      document.querySelector('#world').toBlob(blob=>{window.imageURL=URL.createObjectURL(blob)},webp?'image/webp':'image/png',.93)
    }
  },webp)
  try{
    for(const tick of ticks){
      await page.evaluate(n=>{window.imageURL=null;window.requestedImage=n},tick)
      await position(page,tick)
      await page.waitForFunction(()=>window.imageURL,undefined,{timeout:10000})
      const url=await page.evaluate(()=>imageURL)
      await page.fetch(url,{saveAs:join(folder,tick+(webp?'.webp':'.png'))})
      await page.evaluate(u=>URL.revokeObjectURL(u),url)
    }
  }finally{
    await page.evaluate(()=>finishStills())
  }
}

// Select a real release from the bell sequence and take it over in the
// ordinary replay UI. Keep the active match parked while operating the
// second attempt, then check that every temporary scene closes.
export async function compareAttempt(page,opts) {
  const {dir}=opts
  const values=[]
  const status=async name=>{
    const row=await inspect(page)
    const practice=await page.evaluate(()=>__debug.stats().practice)
    const stat={name,practice,...row}
    console.log(name,row.state,practice?.phase,row.scenes,row.t)
    values.push(stat)
    if(row.errors?.length||row.gl||row.lost)throw Error(JSON.stringify(stat))
    await page.screenshot({path:join(dir,name+'.png')})
    await writeFile(join(dir,'states.json'),JSON.stringify(values,null,2))
    return stat
  }
  const phase=p=>page.waitForFunction(p=>__debug.stats().practice?.phase===p,p,{timeout:25000})
  await bell(page,{...opts,camera:true,stills:[],movie:false})
  await position(page,213)
  const source=await status('source')
  await page.keyboard.press('r')
  await phase('armed')
  await status('armed')
  await page.keyboard.press('Space')
  await page.waitForFunction(()=>__debug.stats().practice.tick>=234)
  const {x,y}=await page.evaluate(()=>({x:innerWidth/2,y:innerHeight/2}))
  await page.mouse.click(x,y,{label:'在高处松开箭弦'})
  await phase('done')
  await status('score')
  await page.keyboard.press('c')
  const together=()=>page.waitForFunction(()=>document.querySelector('#camera-room.paired.ready')&&
    !document.querySelector('#compare-takes')?.hidden,undefined,{timeout:25000})
  await together()
  await position(page,247)
  const split=await status('compare')
  if(split.scenes!==4)throw Error('Missing comparison scene')
  if(opts.export) {
    await exportAsset(page,dir,'alternate','photo')
    await exportAsset(page,dir,'alternate','film')
  }
  await press(page,'退出对照')
  await page.waitForFunction(()=>!document.querySelector('#compare-takes'))
  const single=await status('single')
  if(single.scenes!==3)throw Error('Leaked comparison')
  await page.keyboard.press('c')
  await together()
  await position(page,254)
  await page.mouse.move(x,y,{label:'设置对照运镜起点'})
  await page.mouse.down({button:'left',label:'同步环绕两个视角'})
  await page.mouse.move(x+137,y+24,{steps:5,label:'匹配动作观察角度'})
  await page.mouse.up({button:'left',label:'停在对照侧面'})
  await status('orbit')
  await page.keyboard.press('p')
  await phase('done')
  const done=await status('back')
  if(done.scenes!==2)throw Error('Film still allocated')
  if(values.some(row=>row.t!==source.t||row.xp!==source.xp||row.hp!==source.hp))
    throw Error('Original game changed')
  await press(page,'返回原局')
  await page.waitForFunction(()=>__debug.stats().state==='playing')
  const live=await status('restored')
  if(live.scenes!==1||live.t<source.t||live.t>source.t+90)throw Error('Restore failed')
  await page.goto('about:blank')
}
