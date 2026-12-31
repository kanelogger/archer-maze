import type { Role } from './types'
import { hitsChimney, lanternSite } from './LampContact'
import { STEP } from '../config/balance'
import { pulseRadius, waveHeight } from './BellWave'
import { stepIndex } from './Footing'
import { Reel, type Still } from './Reel'
import { retakePlan } from './Retake'
import { ReplayRecorder, type SoloInput } from './soloReplay'

export const crossingRadius = 1.85
// This is the distant, south-facing lantern already installed by the
// standard layout for this seed. Verify the actual mesh in drills.test.
export const practiceLamp=lanternSite(52,{x:74.76252999566495,y:2.509355155415833,z:53.58},2)
export const drills = {
  crossing: {
    title:'踏风折返', role:'assassin', seed:574, first:195, last:545,
    mission:'贴地闪步夺爪，再从空中折返。',
    hint:'同时轻按 A 和 Q，穿过左侧红球。等金环补满，跳起时轻按 D 和 Q 返回。',
    keys:'A + Q　·　空格　·　D + Q',
  },
  vault: {
    title:'越过钟波', role:'archer', seed:574, first:213, last:375,
    mission:'越过光幕，射中铜锣所在的墙面。',
    hint:'保持当前朝向，按住左键接手，立即按空格。升到最高点时松开左键。',
    keys:'左键蓄力　·　空格　·　松手',
  },
  parry: {
    title:'刀锋还箭', role:'assassin', seed:132, first:253, last:358,
    mission:'迎面弹回飞箭，命中射手。',
    hint:'来箭就在眼前。直接点一下画面挥刀，弹回后还能按 W 和 Q 追击。',
    keys:'左键弹反　·　W + Q',
  },
  wall: {
    title:'借壁转向', role:'archer', seed:42, first:122, last:264,
    mission:'横闪撞墙，蹬墙向前续冲。',
    hint:'已向右闪步。轻按 W 和空格，在接触右墙时蹬墙向前。只用这一次闪步。',
    keys:'接手　·　W + 空格',
  },
  lantern: {
    title:'一箭熄灯',role:'archer',seed:42,first:52,last:270,
    mission:'瞄准长廊尽头的灯，满弓射碎玻璃。',
    hint:'已对准巷尾的油灯。保持不动，按住左键，等准星变金后松手。',
    keys:'按住左键　·　满弓松手',
  },
} as const satisfies Record<string,{
  title:string; role:Role; seed:number; first:number; last:number; mission:string; hint:string; keys:string
}>
export type Drill = keyof typeof drills

// Each demonstration is just a short sequence of normal controls. Both the
// demonstration and handoff use the exact single-player collision, timers,
// pickup placement, opponents, attack rules and arrow convergence code.
export function drillInput(id: Drill, t: number): SoloInput {
  const keys:SoloInput = {
    f:0,r:0,yaw:id==='wall'||id==='lantern'?0:id==='parry'?Math.PI:Math.PI/2,pitch:-.15,
    held:false,pressed:false,release:false,cancel:false,evade:false,jump:false,
  }
  if(id==='lantern'){
    if(t>=35){keys.yaw+=74*.0027;keys.pitch+=69*.0027}
    keys.pressed=t===36
    keys.held=t>=36 && t<90
    keys.release=t===90
  }else if(id==='wall'){
    keys.r=Number(t>=120&&t<128)
    keys.evade=t===120
    keys.jump=t===128
    keys.f=Number(t===128)
  } else if (id==='crossing') {
    keys.f=Number(t>=31&&t<=140)-Number(t>140&&t<=192)
    keys.r=Number(t===397||t===398)-Number(t===196||t===197)
    keys.evade=t===196||t===397
    keys.jump=t===377
  } else if (id==='vault') {
    keys.f=Number(t>=30&&t<64||t>=266&&t<269)
    keys.r=-Number(t>=64&&t<102)
    keys.yaw-=.0027*(t>=195?27:t>=116?11:0)
    keys.pitch-=.0027*(t>=195?15:t>=116?-31:0)
    keys.jump=t===217
    keys.evade=t===267
    keys.held=t>=116&&t<161||t>=195&&t<240
    keys.pressed=t===116||t===195
    keys.release=t===161||t===240
  } else {
    if(t>=30)keys.pitch+=.081
    keys.f=Number(t>=31&&t<113||t>=280&&t<340)
    keys.evade=t===281
    keys.pressed=t===255||t===292
    keys.held=t===255||t>=292&&t<332
    keys.release=t===256||t===332
  }
  return keys
}

export function prepareDrill(id:Drill) {
  const {seed,role,first,last}=drills[id]
  const recording=new ReplayRecorder()
  for(let t=1;t<=last;t++)recording.record(drillInput(id,t))
  const reel=new Reel()
  const playback=recording.branch(seed,role,last)
  const glass=id==='lantern'?(e:Parameters<typeof hitsChimney>[1])=>hitsChimney(practiceLamp,e):undefined
  while(playback.advance()){
    if(playback.game.tick>=first-66)reel.record(playback.game,glass)
  }
  const plan=retakePlan(reel,first)
  if(!plan||plan.first!==first)throw Error('Invalid demonstration')
  return {seed,role,recording,plan,id}
}

export type DrillResult={completed:boolean; summary:string}

export function evaluateDrill(id:Drill, reel:Reel, first:number):DrillResult {
  const begin = reel.get(first).actors[0]
  let outbound=false,claw=false,air=false,reflected=-1,returned=false
  let flight=-1,passed=false,tooLow=false,miss=false,height=0,late=false
  let kick=-1,continuation=0,turned=false,extinguished=false,full=false
  for(let t=first+1;t<=reel.last;t++) {
    const s:Still=reel.get(t)
    const p=s.actors[0]
    if(kick>0&&t>kick&&stepIndex(p)>=0)continuation+=Math.max(0,p.vz)*STEP
    for(const e of s.events){
      if(!e.actor){
        if(e.type==='evade'){
          if(!outbound && !e.y)outbound=true
          if(outbound && claw && (e.y??0)>.1)air=true
        }
        if(outbound && e.type==='power' && e.power==='claw')claw=true
        if(e.type==='deflect')reflected=e.source??-1
        if(e.type==='kick') {
          kick=t
          turned=Math.cos(e.yaw??Math.PI)>.86
        }
        if(e.type==='impact' && e.extinguished && hitsChimney(practiceLamp,e))extinguished=true
        if(e.type==='shot' && flight===-1){
          if(e.shotSpeed!==undefined && e.shotSpeed>47.99)full=true
          height=e.y??0
          late=p.vy<0
          const active=pulseRadius((t-s.bells[0])*STEP)>0
          const arrow=s.arrows.find(a=>a.owner===0 && a.age<=STEP)
          if(active && (e.y??0)>waveHeight && arrow)flight=arrow.id
          else tooLow=true
        }
        if(e.type==='shatter')tooLow=true
        if(e.type==='impact' && e.flight?.id===flight){
          // The target is the far wall behind the first plaza, not the
          // ground, ceiling or the shooter’s side of the square.
          passed = e.x>71.5 && e.y!==undefined && e.y>.25 && Math.abs(e.z-65.25)<2.25
          miss=!passed
        }
      }
      if(e.type==='hurt' && e.source===0 && e.actor===reflected && e.returned)returned=true
    }
  }
  if(id==='lantern')return {completed:extinguished,summary:extinguished?
    '灯灭了。回看本次，选择自动运镜，看玻璃离开灯架的瞬间。':
    full?'准星偏离了灯罩。接手后保持原来的方向，再拉满弓。':'按住左键，等准星变成金色再松手。'}
  if(id==='wall'){
    const completed=turned&&continuation>.9&&!outbound
    return {completed,summary:completed?'借右墙转向，沿墙续冲了 '+continuation.toFixed(2)+' 米。':
      kick<0?'等身体贴近右墙时，按住 W 再轻点空格。':'让身体沿墙向前冲。接手时保持面朝前方。'}
  }
  if(id==='parry')return {completed:returned,summary:returned?'弹回的箭击中了射手。':
    reflected>=0?'已经弹开来箭。面对射手正面挥刀，让箭按原路返回。':'直接点一下画面起手。只有新按下的第一刀能弹反。'}
  if(id==='vault')return {completed:passed,summary:passed?
    '箭越过光幕。放箭时高出波峰上限 '+(height-waveHeight).toFixed(2)+' 米。':
    miss?'箭已飞出，保持开场朝向试试。':tooLow?late?'放箭偏晚。上升到顶点时就松开左键。':
    '放箭偏早。等光幕亮起，跳到最高点再松手。':'按住左键，接着按空格，升到最高处松手。'}
  const end=reel.get(reel.last).actors[0]
  const home=air && Math.hypot(end.x-begin.x,end.z-begin.z)<crossingRadius && end.deaths===begin.deaths
  return {completed:home,summary:home?'获得锐利之爪，并从空中闪回了出发点。':
    !claw?'同时按 A 和 Q 穿过左侧红球，接着松开方向键。':
    !air?'已取得锐利之爪。等闪步恢复后跳起，再按 D 和 Q。':'两次闪步都完成了。回到起点就松开方向键。'}
}
