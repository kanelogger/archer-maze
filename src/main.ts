import { Engine } from '@babylonjs/core/Engines/engine'
import { SoundEngine } from './audio/SoundEngine'
import { Controls } from './scene/Controls'
import { holdForRematch, warmArt } from './scene/WarmArt'
import { MatchSession } from './scene/MatchSession'
import { FirstMatch } from './scene/FirstMatch'
import { primeGloves } from './scene/ViewBow'
import type { Role } from './core/types'
import { Screens, type Settings } from './ui/Screens'
import { Reel } from './core/Reel'
import { ReplayRecorder } from './core/soloReplay'
import { prepareDrill, drills, type Drill } from './core/Drills'
import { Practice } from './ui/Practice'
import { CameraRoom } from './ui/CameraRoom'
import {
  QUALITY_PROFILES,
  detectTier,
  fitQuality,
  FramePacing,
  type QualityMode,
  type QualityProfile,
  type QualityTier,
} from './scene/Quality'

const SETTINGS_KEY = 'archer-maze.settings'

function loadSettings(): Settings {
  const fallback: Settings = { muted: false, sensitivity: 1, volume: 0.8, quality: 'auto' }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return fallback
    const data = JSON.parse(raw) as Partial<Record<keyof Settings, unknown>> | null
    if (!data) return fallback
    const quality = data.quality
    return {
      muted: typeof data.muted === 'boolean' ? data.muted : fallback.muted,
      sensitivity:
        typeof data.sensitivity === 'number' && Number.isFinite(data.sensitivity)
          ? Math.min(2.5, Math.max(0.25, data.sensitivity))
          : fallback.sensitivity,
      volume:
        typeof data.volume === 'number' && Number.isFinite(data.volume)
          ? Math.min(1, Math.max(0, data.volume))
          : fallback.volume,
      quality:
        quality === 'auto' || quality === 'ultra' || quality === 'high' || quality === 'balanced' || quality === 'performance'
          ? (quality as QualityMode)
          : fallback.quality,
    }
  } catch {
    return fallback
  }
}

const canvas = document.querySelector<HTMLCanvasElement>('#world')!
const loading = document.querySelector<HTMLElement>('#loading')!
const sound = new SoundEngine()
const controls = new Controls(canvas, pause)
const settings = loadSettings()
sound.setMuted(settings.muted)
sound.setVolume(settings.volume)
controls.sensitivity = settings.sensitivity
const screens = new Screens(settings, handle)
void primeGloves()
void sound.prime()
let engine: Engine | undefined
let match: MatchSession | undefined
let state: 'home' | 'playing' | 'paused' | 'results' | 'camera' | 'practice' = 'home'
let photographer: CameraRoom | undefined
let practice: Practice | undefined
const completed = new Set<Drill>()
let previous = 0
let activeProfile: QualityProfile = QUALITY_PROFILES.high
let autoTier: QualityTier | undefined
const pacing = new FramePacing()
const graphics = () => (engine ??= new Engine(canvas, true, { stencil: true, audioEngine: false }))

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Private mode or a blocked storage origin: keep the in-memory settings.
  }
}

function resolveProfile(): QualityProfile {
  if (settings.quality !== 'auto') {
    const caps=engine?.getCaps()
    const limit=caps?Math.min(caps.maxTextureSize,caps.maxRenderTextureSize):4096
    return fitQuality(QUALITY_PROFILES[settings.quality],canvas.clientWidth,canvas.clientHeight,limit)
  }
  return QUALITY_PROFILES[autoTier ?? detectTier(engine?.getGlInfo().renderer ?? '')]
}

function applyQuality(profile: QualityProfile = resolveProfile()) {
  activeProfile = profile
  engine?.setHardwareScalingLevel(1 / profile.renderScale)
  match?.setQuality(profile)
}

// Only development builds accept a repeatable map seed for QA.
const fixed = import.meta.env.DEV && new URLSearchParams(location.search).get('seed')
const testSeed = fixed && /^\d{1,10}$/.test(fixed) && Number(fixed) <= 0xffffffff ? Number(fixed) : undefined

function newSession(playerRole: Role = 'archer') {
  const seed = testSeed ?? crypto.getRandomValues(new Uint32Array(1))[0]
  const graphicsEngine = graphics()
  const profile = resolveProfile()
  activeProfile = profile
  graphicsEngine.setHardwareScalingLevel(1 / profile.renderScale)
  return new MatchSession(seed, graphicsEngine, controls, sound, true, playerRole, undefined, profile)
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
  if (settings.quality === 'auto' && !match.game.done) {
    const next = pacing.sample(now, activeProfile.tier)
    if (next) {
      autoTier = next
      applyQuality(QUALITY_PROFILES[next])
    }
  }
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
  if (practice) {
    practice.interrupt()
    return
  }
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
  if(settings.quality==='ultra')applyQuality()
  engine.resize()
  match.start()
  pacing.reset()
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
    match = draft ?? newSession(role)
    if (draft) draft.setPlayerRole(role)
    applyQuality()
    match.recording = new ReplayRecorder()
    match.reel = new Reel()
    match.reel.record(match.game)
    if (document.hidden) {
      screens.playing()
      state = 'paused'
      screens.pause(false)
    } else {
      resume()
    }
  } catch (error) {
    console.error(error)
    exitMatch()
    screens.fail()
  }
}

function rewind() {
  if (!engine || !match?.ready || !match.reel || state==='home' || state==='camera' || practice) return
  const was=state
  if (was==='playing') {
    engine.stopRenderLoop(frame)
    match.stop()
  }
  const panel=document.querySelector<HTMLDialogElement>('#panel')!
  if (panel.open) panel.close()
  state='camera'
  const original=match, device=engine
  const restore = (direct:boolean) => {
    practice=undefined
    photographer=undefined
    if (was==='results') {
      state='results'
      panel.showModal()
      refreshPanel()
    } else if (direct) {
      resume()
    } else {
      state='paused'
      screens.pause()
      refreshPanel()
    }
  }
  photographer=new CameraRoom(device,canvas,sound,match.reel,match.seed,restore,activeProfile,plan=>{
    photographer=undefined
    state='practice'
    practice=new Practice(device,canvas,controls,sound,{
      seed:original.seed,role:original.game.history.role,recording:original.recording!,originalTick:original.game.tick,
    },plan,activeProfile,restore)
  })
}

window.addEventListener('keydown',e=>{
  if(e.repeat || e.isComposing || e.altKey || e.metaKey || e.ctrlKey)return
  if(state==='paused' && e.code==='KeyP') {
    const available=document.querySelector('#panel[open] [data-action="camera"]')
    if(!available || document.querySelector('dialog[open]:not(#panel)'))return
    if(e.target instanceof HTMLElement && e.target.matches('select,input:not([type=range]),textarea,[contenteditable]'))return
    e.preventDefault()
    rewind()
    return
  }
  if(state!=='playing')return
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
  practice?.dispose()
  practice=undefined
  controls.stop()
  first.dispose()
  state = 'home'
  loading.hidden = true
  engine?.stopRenderLoop(frame)
  releaseArt()
  match?.dispose()
  match = undefined
  screens.showHome()
}

function train(id:Drill) {
  if (state!=='home' || practice) return
  const device=graphics()
  const release=holdForRematch(device)
  first.dispose()
  releaseArt()
  applyQuality()
  screens.playing()
  try {
    const {plan,...clip}=prepareDrill(id)
    state='practice'
    practice=new Practice(device,canvas,controls,sound,clip,plan,activeProfile,()=>{
      practice=undefined
      state='home'
      screens.showHome()
      screens.drills(completed)
    },()=>completed.add(id),release)
  } catch(error) {
    release()
    console.error(error)
    exitMatch()
    screens.fail()
  }
}

function handle(key: string, role?: Role) {
  sound.unlock()
  if (key.startsWith('drill-') && Object.hasOwn(drills,key.slice(6))) {
    train(key.slice(6) as Drill)
    return
  }
  switch (key) {
    case 'codex':
      screens.showPowers(state === 'paused' ? match?.game.actors[0] : undefined)
      break
    case 'drills':
      screens.drills(completed)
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
      saveSettings()
      screens.refresh()
      break
    case 'quality':
      autoTier = undefined
      pacing.reset()
      applyQuality()
      refreshPanel()
      saveSettings()
      break
    case 'sensitivity':
      controls.sensitivity = settings.sensitivity
      saveSettings()
      return
    case 'volume':
      sound.setVolume(settings.volume)
      saveSettings()
      return
    case 'exit':
      exitMatch()
      break
  }
  sound.ui()
}

// Restore a stopped battlefield after camera exit, visibility changes
// or a resize clears the back buffer. Leave timers and replay input alone.
let refresh=0
function refreshPanel() {
  if((state!=='paused'&&state!=='results')||document.hidden||refresh)return
  refresh=requestAnimationFrame(()=>{
    refresh=0
    if((state!=='paused'&&state!=='results')||document.hidden||!match?.ready)return
    if(settings.quality==='ultra')applyQuality()
    engine?.resize()
    match.render(0,1)
  })
}

document.addEventListener('visibilitychange',refreshPanel)
window.addEventListener('resize', () => {
  pacing.reset()
  if(state==='playing') {
    if(settings.quality==='ultra')applyQuality()
    engine?.resize()
  } else refreshPanel()
})

if (import.meta.env.DEV) {
  Object.assign(window, {
    __debug: {
      stats: () => ({
        state,
        practice: practice?.debug(),
        preflight: first.status,
        warmedImages: art.count(),
        warmedAudio: match ? [] : sound.stats().preparedRates,
        qualityMode: settings.quality,
        quality: activeProfile.tier,
        renderScale: activeProfile.renderScale,
        autoFps: settings.quality === 'auto' ? pacing.fps : undefined,
        ...match?.stats(),
      }),
      get game() {
        return match?.game
      },
    },
  })
  import.meta.hot?.dispose(() => {
    photographer?.dispose()
    practice?.dispose()
    first.dispose()
    releaseArt()
    match?.dispose()
    controls.dispose()
    sound.dispose()
    engine?.dispose()
  })
}
