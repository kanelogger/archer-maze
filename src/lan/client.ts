import { Engine } from '@babylonjs/core/Engines/engine'
import { SoundEngine } from '../audio/SoundEngine'
import { STEP } from '../config/balance'
import { compareRank } from '../core/progression'
import { Controls } from '../scene/Controls'
import { MatchSession } from '../scene/MatchSession'
import { primeGloves } from '../scene/ViewBow'
import { QUALITY_PROFILES, detectTier, lowerTier, type QualityProfile } from '../scene/Quality'
import { DuelView } from './DuelView'
import { Lobby } from './Lobby'
import type { ClientMessage, Seat, ServerMessage } from './protocol'

const canvas = document.querySelector<HTMLCanvasElement>('#world')!
const loading = document.querySelector<HTMLElement>('#loading')!
const sound = new SoundEngine()
const controls = new Controls(canvas, pause)
let muted = false
let engine: Engine | undefined
let seat: Seat | undefined
let duel: { game: DuelView; session: MatchSession } | undefined
let state: 'lobby' | 'loading' | 'countdown' | 'playing' | 'menu' | 'results' | 'closed' = 'lobby'
let previous = 0
let receivedAt = 0
let sentAt = -Infinity
let activeProfile: QualityProfile = QUALITY_PROFILES.high
let qualityCheck = 0
let slowSeconds = 0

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
    state = 'playing'
  },
  leave() { leave('重新连接可再次加入房间。', '已退出房间') },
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
    if (state === 'playing' && now - qualityCheck >= 1000) {
      qualityCheck = now
      const fps = session.stats().fps
      if (fps > 0 && fps < 45) {
        slowSeconds++
        if (slowSeconds >= 3) {
          const next = lowerTier(activeProfile.tier)
          if (next) {
            activeProfile = QUALITY_PROFILES[next]
            engine?.setHardwareScalingLevel(1 / activeProfile.renderScale)
            session.setQuality(activeProfile)
          }
          slowSeconds = 0
        }
      } else {
        slowSeconds = 0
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
      qualityCheck = 0
      slowSeconds = 0
      engine.setHardwareScalingLevel(1 / activeProfile.renderScale)
      engine.resize()
      const game = new DuelView(message.seed, seat, message.snapshot)
      const session = new MatchSession(message.seed, engine, controls, sound, true, game.actors[0].role, game, activeProfile)
      duel = { game, session }
      session.start(false)
      engine.runRenderLoop(frame)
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
      game.receive(message.snapshot, () => session.presentStep())
      break
    }
    case 'results':
      if (!duel) return
      state = 'results'
      engine?.stopRenderLoop(frame)
      duel.session.stop()
      sound.end(message.ranks[0].id === duel.game.seat && compareRank(message.ranks[0], message.ranks[1]) !== 0)
      lobby.results(message.ranks, duel.game.seat)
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
  .then(data => lobby.setAddresses(data.urls))
  .catch(() => lobby.setAddresses([]))
window.addEventListener('resize', () => engine?.resize())
window.addEventListener('pagehide', () => socket.close())
