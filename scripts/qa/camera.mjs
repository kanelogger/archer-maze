// Dedicated ego-lite page, local Vite server. Exercise actual download
// handlers. The browser profile and the system audio settings are untouched.
import { mkdir, writeFile, stat } from 'node:fs/promises'
import { resolve, isAbsolute } from 'node:path'
import { pickRole } from './pick-role.mjs'

export async function camera(page,{root,port=5217,width=1920,role='archer'}){
  if(!isAbsolute(root) || !Number.isInteger(port))throw Error('Local audit only')
  const out=file=>resolve(root,file)
  await mkdir(root,{recursive:true})
  await page.cdp('Emulation.setDeviceMetricsOverride',{width,height:Math.round(width*9/16),deviceScaleFactor:1,mobile:false})
  await page.goto('http://127.0.0.1:'+port+'/?seed=42')
  await page.evaluate(async()=>{
    const path='/src/audio/SoundEngine.ts'
    const source=performance.getEntriesByType('resource').find(e=>new URL(e.name).pathname===path)
    const {SoundEngine}=await import(source?.name??path)
    const prepare=SoundEngine.prototype.prepare
    SoundEngine.prototype.prepare=function(ctx){
      prepare.call(this,ctx)
      this.meter.disconnect(ctx.destination)
      const mute=ctx.createGain()
      mute.gain.value=0
      this.meter.connect(mute).connect(ctx.destination)
    }
    window.faults=[]
    addEventListener('error',e=>faults.push(e.message))
    addEventListener('unhandledrejection',e=>faults.push(String(e.reason)))
    const original=console.error
    console.error=(...args)=>{faults.push(args.join(' ').slice(0,2000));original.apply(console,args)}
  })
  const click=async(label)=>{
    const snap=await page.snapshot()
    const row=snap.split('\n').find(line=>line.includes('button[')&&line.includes('="'+label+'"'))
    const ref=row?.match(/@\d+/)?.[0]
    if(!ref)throw Error(snap)
    await page.click(ref)
  }
  await click('开始游戏')
  await pickRole(page,role)
  await page.waitForFunction(()=>__debug.game?.time>.9,undefined,{timeout:20000})
  await page.mouse.down({button:'left',label:'测试蓄力及连击'})
  await page.waitForFunction(()=>__debug.game.time>1.75)
  await page.mouse.up({button:'left',label:'发射并记录轨迹'})
  await page.waitForFunction(()=>__debug.game.time>2.6)
  await page.keyboard.press('p')
  await page.waitForFunction(()=>document.querySelector('#camera-room.ready'),undefined,{timeout:17000})
  const status=()=>page.evaluate(()=>({ ...__debug.stats(), tick:__debug.game.tick, faults, gl:document.querySelector('#world').getContext('webgl2').getError()}))
  const at=await status()
  const snap=async name=>{
    await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)})
    await page.screenshot({path:out(role+'-'+name+'.png')})
  }
  await snap('room')
  await click('人像')
  await snap('portrait')
  const collect=async(label,name)=>{
    const file=page.waitForEvent('download',{timeout:30000})
    await click(label)
    const download=await file
    const ext=download.suggestedFilename().split('.').pop()
    const path=out(role+'-'+name+'.'+ext)
    await download.saveAs(path)
    return {path,size:(await stat(path)).size}
  }
  const photo=await collect('保存照片','photo')
  if(role==='archer'){
    await click('追箭')
    await page.keyboard.press('ArrowRight')
    await snap('flight')
  }
  const clip=await collect('导出片段','clip')
  const end=await status()
  if(end.tick!==at.tick||end.state!=='camera'||end.scenes!==2||end.faults.length||end.gl)
    throw Error('Preview changed the live match '+JSON.stringify(end))
  await page.keyboard.press('p')
  await page.waitForFunction(tick=>__debug.game.tick>=tick+10,at.tick)
  const restored=await status()
  await page.keyboard.press('Escape')
  if(restored.scenes!==1||restored.faults.length||restored.gl)throw Error('Leaked replay '+JSON.stringify(restored))
  await writeFile(out(role+'.json'),JSON.stringify({at,end,photo,clip,restored},null,2))
  await page.goto('about:blank')
  return {tick:at.tick,paused:end.tick,back:restored.tick,photo,clip,errors:end.faults}
}
