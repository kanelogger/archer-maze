// Ego-lite only. The single-file builds have no private development API.
// Silence the physical endpoint of this test document while leaving the
// game signal, stereo export and any offline rendering contexts intact.
import { mkdir,writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pickRole } from './pick-role.mjs'

export function quiet() {
  if(window.packageCheck)return
  const issues=[]
  window.packageCheck={issues}
  addEventListener('error',e=>issues.push(String(e.message)))
  addEventListener('unhandledrejection',e=>issues.push(String(e.reason)))
  const proto=AudioNode.prototype
  const connect=proto.connect,disconnect=proto.disconnect
  const ends=new WeakMap()
  function endpoint(node,destination) {
    return node.context instanceof AudioContext && destination===node.context.destination
  }
  proto.connect=function(destination,...args){
    if(!endpoint(this,destination))return connect.call(this,destination,...args)
    let end=ends.get(this.context)
    if(!end){
      end=this.context.createGain()
      end.gain.value=0
      connect.call(end,destination)
      ends.set(this.context,end)
    }
    connect.call(this,end,...args)
    return destination
  }
  proto.disconnect=function(...args) {
    if(endpoint(this,args[0]))args[0]=ends.get(this.context)??args[0]
    return disconnect.apply(this,args)
  }
}

export function watchRoom() {
  if(!['localhost','127.0.0.1'].includes(location.hostname))throw Error('Loopback only')
  if(window.roomLog)return
  const report=window.roomLog={joined:[],frames:[],events:[],lives:[],started:0,counts:{},requests:{},paired:0,halfMax:0}
  const send=WebSocket.prototype.send
  const first=new WeakSet()
  WebSocket.prototype.send=function(message){
    if(!first.has(this)){
      first.add(this)
      this.addEventListener('message',e=>{
        const m=JSON.parse(e.data),s=m.snapshot
        report.counts[m.type]=(report.counts[m.type]??0)+1
        if(m.type==='prepare'){
          report.joined=m.players.map(o=>[o.name,o.role])
          report.seed=m.seed
          report.count=s.actors.length
          report.frames=[]
          report.events=[]
          report.lives=[]
        }
        if(m.type==='results')report.ranks=m.ranks.map(a=>[a.name,a.xp,a.kills,a.deaths])
        if(m.type!=='frame')return
        if(s.between) {
          report.paired++
          if(s.tick<=600)report.halfMax=Math.max(report.halfMax,JSON.stringify(s.between).length)
        }
        report.started ||= performance.now()
        report.last=s.tick
        if(s.tick<=650||s.tick%60===0)report.frames.push([s.tick,...s.actors.slice(0,2).map(a=>
          [a.x,a.z,a.y,a.hp,a.armor,a.xp,a.kills,a.deaths,a.stepCooldown])])
        for(const batch of s.events)for(const event of batch.events)if(event.actor<2||event.source<2){
          report.events.push([batch.tick,event.type,event.actor,event.source,event.plaza,event.flight?.id])
        }
      })
    }
    const request=JSON.parse(message)
    report.requests[request.type]=(report.requests[request.type]??0)+1
    return send.call(this,message)
  }
}

async function find(page,kind,name) {
  const snap=await page.snapshot()
  const ref=snap.split('\n').find(line=>line.includes(kind)&&line.includes(name))?.match(/@\d+/)?.[0]
  if(!ref)throw Error('Missing '+name+'\n'+snap.slice(0,1800))
  return ref
}
export async function click(page,name) {
  await page.click(await find(page,'button',name))
}

export function readPanel(){
  const canvas=document.querySelector('#world')
  const gl=canvas.getContext('webgl2')
  return {gl:gl.getError(),lost:gl.isContextLost(),debug:!!window.__debug,issues:window.packageCheck?.issues,
    screen:[canvas.width,canvas.height],time:document.querySelector('.clock b')?.textContent,
    unavailable:!!document.querySelector('#loading:not([hidden])')}
}

export async function localMatch(host,guest,dir) {
  const users=[host,guest]
  await mkdir(dir,{recursive:true})
  for(const user of users) {
    const snap=await user.snapshot()
    if(!snap.includes('已加入 2/8'))throw Error(snap)
    await user.evaluate(quiet)
    await user.evaluate(watchRoom)
  }
  const pair=fn=>Promise.all(users.map(fn))
  const capture=async name=>pair((p,i)=>p.screenshot({path:join(dir,name+'-'+(i+1)+'.png')}))
  await host.fill(await find(host,'textbox','你的昵称'),'石楸')
  await guest.fill(await find(guest,'textbox','你的昵称'),'寒枝')
  await click(host,'弓箭手 远程蓄力')
  await click(guest,'刺客 双刃近战')
  await capture('lobby')
  await click(host,'准备对战')
  await guest.waitForFunction(()=>document.body.innerText.includes('已准备 1/2'))
  await click(guest,'准备对战')
  await pair(p=>p.waitForFunction(()=>window.roomLog?.last>36,undefined,{timeout:55000}))
  const play=async(p,i)=>{
    await p.cdp('Page.bringToFront')
    await p.waitForFunction(()=>!document.hidden)
    const snap=await p.snapshot()
    if(snap.includes('继续游戏'))await click(p,'继续游戏')
    await p.waitForFunction(()=>!document.querySelector('#panel').open)
    const start=await p.evaluate(()=>roomLog.last)
    const shot=name=>p.screenshot({path:join(dir,name+'-'+(i+1)+'.png')})
    await shot('start')
    await p.keyboard.down('w')
    await p.keyboard.press('q')
    await p.keyboard.press('Space')
    await p.mouse.down({button:'left',label:'验证联机移动与攻击'})
    await p.waitForFunction(t=>roomLog.last>=t+23,start)
    await p.keyboard.up('w')
    await shot('evade')
    await p.waitForFunction(t=>roomLog.last>=t+59,start)
    await p.mouse.up({button:'left',label:'松开联机攻击按键'})
    await p.keyboard.press('h')
    await p.waitForFunction(t=>roomLog.last>=t+89,start)
    await shot('minimal')
    await p.keyboard.press('h')
    await p.keyboard.down('m')
    await p.waitForFunction(t=>roomLog.last>=t+118,start)
    await shot('map')
    await p.keyboard.up('m')
  }
  for(const [i,p] of users.entries())await play(p,i)
  const panels=await pair(p=>p.evaluate(readPanel))
  const logs=await pair(p=>p.evaluate(()=>roomLog))
  let same=0
  const common=new Map(logs[0].frames.map(r=>[r[0],JSON.stringify(r)]))
  for(const row of logs[1].frames){
    if(!common.has(row[0]))continue
    if(common.get(row[0])!==JSON.stringify(row))throw Error('Divergent network state '+row[0])
    same++
  }
  const result={panels,logs,same}
  await writeFile(join(dir,'room.json'),JSON.stringify(result))
  console.log({panels,same,events:logs[0].events.slice(0,20),joined:logs[0].joined,seed:logs[0].seed})
  if(same<40||logs[0].count!==8||logs[0].seed!==logs[1].seed||panels.some(p=>p.gl||p.lost||p.issues.length))throw Error('LAN check failed')
  return result
}
