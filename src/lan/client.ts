import { Engine } from '@babylonjs/core/Engines/engine'
import { SoundEngine } from '../audio/SoundEngine'
import { STEP } from '../config/balance'
import { compareRank } from '../core/progression'
import { Controls } from '../scene/Controls'
import { Reel } from '../core/Reel'
import { CameraRoom } from '../ui/CameraRoom'
import { MatchSession } from '../scene/MatchSession'
import { primeGloves } from '../scene/ViewBow'
import { QUALITY_PROFILES, detectTier, FramePacing, type QualityProfile } from '../scene/Quality'
import { DuelView } from './DuelView'
import { Lobby } from './Lobby'
import type { ClientMessage, Seat, ServerMessage } from './protocol'

const canvas = document.querySelector<HTMLCanvasElement>('#world')!
const loading = document.querySelector<HTMLElement>('#loading')!
const sound = new SoundEngine()
const controls = new Controls(canvas, pause)
let muted = false
let warmTimer:number|undefined
let photo: CameraRoom|undefined
let engine: Engine | undefined
let seat: Seat | undefined
let duel: { game: DuelView; session: MatchSession } | undefined
let state: 'lobby' | 'loading' | 'countdown' | 'playing' | 'menu' | 'results' | 'closed' = 'lobby'
let previous = 0
let receivedAt = 0
let sentAt = -Infinity
let activeProfile: QualityProfile = QUALITY_PROFILES.high
const pacing = new FramePacing()

const lobby = new Lobby({
  send(message) {
    sound.unlock()
    sound.ui()
    send(message)
  },
  resume() {
    if (state !== 'menu' || !duel) return
    lobby.playing()
    sound.unlock()
    controls.start(duel.game.actors[0])
    pacing.reset()
    state = 'playing'
  },
  leave() { leave('重新连接可再次加入房间。', '已退出房间') },
  review,
  mute() {
    muted = !muted
    sound.setMuted(muted)
    if (!muted) sound.unlock()
    return muted
  },
})
void primeGloves()
void sound.prime()

function send(message: ClientMessage) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

function pause() {
  if (state !== 'playing') return
  state = 'menu'
  send({ type: 'idle' })
  lobby.pause()
}

function release() {
  window.clearTimeout(warmTimer)
  photo?.dispose()
  photo=undefined
  document.body.classList.remove('focus-play')
  loading.hidden = true
  engine?.stopRenderLoop(frame)
  duel?.session.dispose()
  duel = undefined
}

function leave(reason: string, title?: string) {
  if (state === 'closed') return
  state = 'closed'
  socket.close()
  release()
  lobby.error(reason, title)
}

function failed(error: unknown) {
  console.error(error)
  leave('请使用支持 WebGL 2 的桌面浏览器，重新连接后再试。', '迷宫载入失败')
}

// In a background tab requestAnimationFrame can stop altogether.
// Keep CPU setup and the two zero-time warm-up draws moving until
// loaded. The server alone starts the countdown and simulation.
function loadInBackground(session:MatchSession) {
  const poll=()=>{
    if(state!=='loading'||duel?.session!==session||session.ready)return
    try{
      if(document.hidden || performance.now()-previous>165){
        session.prepare(50)
        frame()
      }
      if(!session.ready&&state==='loading')warmTimer=window.setTimeout(poll,200)
    }catch(error){failed(error)}
  }
  window.clearTimeout(warmTimer)
  warmTimer=window.setTimeout(poll,200)
}

// Local camera tools are available only after the final rankings.
// No rewind, alternate inputs or pauses can affect a live room.
function review() {
  if (state!=='results'||photo||!duel?.session.reel||!engine)return
  const panel=document.querySelector<HTMLDialogElement>('#panel')!
  panel.close()
  photo=new CameraRoom(engine,canvas,sound,duel.session.reel,duel.session.seed,()=>{
    photo=undefined
    if(state==='results'&&!panel.open)panel.showModal()
    refreshResults()
  },activeProfile)
}

window.addEventListener('keydown',e=>{
  if(e.repeat||e.metaKey||e.ctrlKey||e.altKey||e.isComposing||photo)return
  if(e.code==='KeyH'&&state==='playing'){
    e.preventDefault()
    document.body.classList.toggle('focus-play')
  }
  if(e.code==='KeyP'&&state==='results'){
    e.preventDefault()
    review()
  }
})

// The final snapshot may reach a hidden tab after its last rendered
// frame. WebGL can discard that frame on hide, resize or camera exit.
// Coalesce those transitions without starting another simulation loop.
let refresh=0
function refreshResults() {
  if(state!=='results'||photo||document.hidden||refresh)return
  refresh=requestAnimationFrame(()=>{
    refresh=0
    if(state!=='results'||photo||document.hidden||!duel)return
    engine?.resize()
    duel.session.render(0,1)
  })
}

function frame() {
  if (!duel) return
  const { game, session } = duel
  try {
    if (!session.ready) {
      session.warmUp()
      if (session.ready) {
        loading.hidden = true
        lobby.loading([seat ?? 0])
        send({ type: 'loaded' })
      }
      previous = performance.now()
      return
    }
    const now = performance.now()
    const dt = Math.min(0.1, (now - previous) / 1000)
    previous = now
    const player = game.actors[0]
    const command = state === 'playing' && player.hp ? controls.read() : undefined
    if (command && (now - sentAt >= STEP * 1000 - 1 || command.pressed || command.release || command.cancel || command.evade || command.jump)) {
      send({ type: 'input', life: player.deaths, command })
      sentAt = now
    }
    const elapsed = (now - receivedAt) / 1000
    session.render(dt, Math.min(1, elapsed / (2 * STEP)), command
      ? self => game.preview(self, command, elapsed)
      : undefined)
    if (state === 'playing') {
      const next = pacing.sample(now, activeProfile.tier)
      if (next) {
        activeProfile = QUALITY_PROFILES[next]
        engine?.setHardwareScalingLevel(1 / activeProfile.renderScale)
        session.setQuality(activeProfile)
      }
    }
  } catch (error) {
    failed(error)
  }
}

function receive(message: ServerMessage) {
  if (state === 'closed') return
  switch (message.type) {
    case 'lobby':
      if (duel) release()
      seat = message.seat
      state = 'lobby'
      lobby.lobby(message)
      break
    case 'loading':
      if (state === 'loading') lobby.loading(message.loaded)
      break
    case 'prepare': {
      if (seat === undefined) return
      state = 'loading'
      lobby.playing()
      loading.hidden = false
      engine ??= new Engine(canvas, true, { stencil: true, audioEngine: false })
      activeProfile = QUALITY_PROFILES[detectTier(engine.getGlInfo().renderer)]
      pacing.reset()
      engine.setHardwareScalingLevel(1 / activeProfile.renderScale)
      engine.resize()
      const game = new DuelView(message.seed, seat, message.snapshot)
      const session = new MatchSession(message.seed, engine, controls, sound, true, game.actors[0].role, game, activeProfile)
      duel = { game, session }
      session.reel=new Reel()
      session.reel.record(game)
      session.start(false)
      previous=performance.now()
      engine.runRenderLoop(frame)
      loadInBackground(session)
      break
    }
    case 'countdown':
      if (!duel) return
      lobby.countdown(message.seconds)
      if (message.seconds > 0) {
        state = 'countdown'
      } else {
        state = 'playing'
        sentAt = -Infinity
        receivedAt = performance.now()
        // Starting via a server message is not a mouse gesture. Capture on
        // the first canvas click, with right-drag available as a fallback.
        controls.start(duel.game.actors[0], false)
        if (document.hidden) {
          controls.stop()
          pause()
        }
      }
      break
    case 'frame': {
      if (!duel) return
      const { game, session } = duel
      receivedAt = performance.now()
      session.savePose()
      game.receive(message.snapshot, () => {
        if(message.snapshot.between && game.tick===message.snapshot.tick-1)session.savePose(true)
        session.presentStep()
      })
      break
    }
    case 'results':
      if (!duel) return
      state = 'results'
      engine?.stopRenderLoop(frame)
      duel.session.stop()
      sound.end(message.ranks[0].id === duel.game.seat && compareRank(message.ranks[0], message.ranks[1]) !== 0)
      lobby.results(message.ranks, duel.game.seat)
      refreshResults()
      break
    case 'rematch':
      if (state === 'results') lobby.rematch(message.waiting)
      break
    case 'error':
      if (seat !== undefined && state === 'lobby') lobby.notice(message.message)
      else leave(message.message)
      break
  }
}

if (location.protocol !== 'http:') throw Error('请使用房间的局域网网址')
const socket = new WebSocket('ws://' + location.host + '/play')
socket.onmessage = event => {
  try {
    receive(JSON.parse(event.data))
  } catch (error) {
    failed(error)
  }
}
socket.onclose = () => leave('请确认房主仍在运行游戏，并检查局域网连接。', '房间已断开')
void fetch('/room.json').then(response => response.json())
  .then(data => lobby.setAddresses(data.urls,data.localOnly))
  .catch(() => lobby.setAddresses([]))
window.addEventListener('resize', () => {
  pacing.reset()
  if(state==='results')refreshResults()
  else if(!photo)engine?.resize()
})
document.addEventListener('visibilitychange',()=>{
  pacing.reset()
  refreshResults()
})
window.addEventListener('pagehide', () => {
  release()
  socket.close()
})
