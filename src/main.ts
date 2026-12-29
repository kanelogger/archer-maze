import { Engine } from '@babylonjs/core/Engines/engine'
import { SoundEngine } from './audio/SoundEngine'
import { Controls } from './scene/Controls'
import { holdForRematch, warmArt } from './scene/WarmArt'
import { MatchSession } from './scene/MatchSession'
import { FirstMatch } from './scene/FirstMatch'
import { primeGloves } from './scene/ViewBow'
import type { Role } from './core/types'
import { Screens } from './ui/Screens'
import { Reel } from './core/Reel'
import { CameraRoom } from './ui/CameraRoom'

const canvas = document.querySelector<HTMLCanvasElement>('#world')!
const loading = document.querySelector<HTMLElement>('#loading')!
const sound = new SoundEngine()
const controls = new Controls(canvas, pause)
const settings = { muted: false, sensitivity: 1, volume: 0.8 }
const screens = new Screens(settings, handle)
void primeGloves()
void sound.prime()
let engine: Engine | undefined
let match: MatchSession | undefined
let state: 'home' | 'playing' | 'paused' | 'results' | 'camera' = 'home'
let photographer: CameraRoom | undefined
let previous = 0
const graphics = () => (engine ??= new Engine(canvas, true, { stencil: true, audioEngine: false }))
function newSession(playerRole: Role = 'archer') {
  // The optional repeatable seed exists only in the development bundle.
  const fixed = import.meta.env.DEV && new URLSearchParams(location.search).get('seed')
  const seed =
    fixed && /^\d{1,10}$/.test(fixed) && Number(fixed) <= 0xffffffff
      ? Number(fixed)
      : crypto.getRandomValues(new Uint32Array(1))[0]
  return new MatchSession(seed, graphics(), controls, sound, true, playerRole)
}
const first = new FirstMatch(newSession)
const art = warmArt(graphics, () => first.begin())
let releasePreviousArt: (() => void) | undefined

function releaseArt() {
  art.release()
  releasePreviousArt?.()
  releasePreviousArt = undefined
}

function frame() {
  if (!match || state !== 'playing') return
  const now = performance.now()
  if (!match.ready) {
    try {
      match.warmUp()
      loading.hidden = match.ready
      if (match.ready) releaseArt()
    } catch (error) {
      console.error(error)
      exitMatch()
      screens.fail()
    }
    previous = performance.now()
    return
  }
  match.frame(Math.min(0.1, (now - previous) / 1000))
  previous = now
  if (match.game.done) {
    state = 'results'
    match.stop()
    engine?.stopRenderLoop(frame)
    const ranks = match.game.rankings()
    sound.end(!ranks[0].id)
    screens.results(ranks, match.game.history)
  }
}

function pause() {
  if (state !== 'playing' || !match) return
  state = 'paused'
  loading.hidden = true
  match.stop()
  engine?.stopRenderLoop(frame)
  screens.pause(match.ready)
}

function resume() {
  if (!match || !engine) return
  state = 'playing'
  screens.playing()
  loading.hidden = match.ready
  engine.resize()
  match.start()
  previous = performance.now()
  engine.runRenderLoop(frame)
}

function start(role: Role) {
  if (state === 'playing') return
  try {
    if (match && engine && state === 'results') releasePreviousArt = holdForRematch(engine)
    match?.dispose()
    match = undefined
    const draft = first.take()
    if (draft) {
      draft.setPlayerRole(role)
      match = draft
    } else {
      match = newSession(role)
    }
    match.reel = new Reel()
    match.reel.record(match.game)
    resume()
  } catch (error) {
    console.error(error)
    exitMatch()
    screens.fail()
  }
}

function rewind() {
  if (!engine || !match?.ready || !match.reel || state==='home' || state==='camera') return
  const was=state
  if (was==='playing') {
    engine.stopRenderLoop(frame)
    match.stop()
  }
  const panel=document.querySelector<HTMLDialogElement>('#panel')!
  if (panel.open) panel.close()
  state='camera'
  photographer=new CameraRoom(engine,canvas,sound,match.reel,match.seed,direct=>{
    photographer=undefined
    if (was==='results') {
      state='results'
      panel.showModal()
    } else if (direct) {
      resume()
    } else {
      state='paused'
      screens.pause()
    }
  })
}

window.addEventListener('keydown',e=>{
  if(e.repeat || e.altKey || e.metaKey || e.ctrlKey || state!=='playing')return
  if(e.code==='KeyP'){
    e.preventDefault()
    rewind()
  }
  if(e.code==='KeyH'){
    e.preventDefault()
    document.body.classList.toggle('focus-play')
  }
})

function exitMatch() {
  state = 'home'
  loading.hidden = true
  engine?.stopRenderLoop(frame)
  releaseArt()
  match?.dispose()
  match = undefined
  screens.showHome()
}

function handle(key: string, role?: Role) {
  sound.unlock()
  switch (key) {
    case 'codex':
      screens.showPowers(state === 'paused' ? match?.game.actors[0] : undefined)
      break
    case 'leaderboard':
      screens.showLeaderboard()
      break
    case 'play':
      screens.selectRole()
      break
    case 'pick-role':
      if (role) start(role)
      break
    case 'resume':
      if (state === 'paused') resume()
      break
    case 'camera':
      rewind()
      return
    case 'sound':
      settings.muted = !settings.muted
      sound.setMuted(settings.muted)
      screens.refresh()
      break
    case 'sensitivity':
      controls.sensitivity = settings.sensitivity
      return
    case 'volume':
      sound.setVolume(settings.volume)
      return
    case 'exit':
      exitMatch()
      break
  }
  sound.ui()
}

window.addEventListener('resize', () => {
  if (state === 'playing') engine?.resize()
})

if (import.meta.env.DEV) {
  Object.assign(window, {
    __debug: {
      stats: () => ({
        state,
        preflight: first.status,
        warmedImages: art.count(),
        warmedAudio: match ? [] : sound.stats().preparedRates,
        ...match?.stats(),
      }),
      get game() {
        return match?.game
      },
    },
  })
  import.meta.hot?.dispose(() => {
    photographer?.dispose()
    first.dispose()
    releaseArt()
    match?.dispose()
    controls.dispose()
    sound.dispose()
    engine?.dispose()
  })
}
