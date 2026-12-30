import { Engine } from '@babylonjs/core/Engines/engine'
import { SoundEngine } from './audio/SoundEngine'
import { Controls } from './scene/Controls'
import { holdForRematch, warmArt } from './scene/WarmArt'
import { MatchSession } from './scene/MatchSession'
import { FirstMatch } from './scene/FirstMatch'
import { primeGloves } from './scene/ViewBow'
import type { Role } from './core/types'
import { Screens, type Settings } from './ui/Screens'
import { prepareMap, startRankedMatch, type RankedMatch } from './core/leaderboard'
import { Reel } from './core/Reel'
import { CameraRoom } from './ui/CameraRoom'
import {
  QUALITY_PROFILES,
  detectTier,
  lowerTier,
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
        quality === 'auto' || quality === 'high' || quality === 'balanced' || quality === 'performance'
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
let ranked: RankedMatch | undefined
let launching: { paused: boolean } | undefined
let state: 'home' | 'playing' | 'paused' | 'results' | 'camera' = 'home'
let photographer: CameraRoom | undefined
let previous = 0
let activeProfile: QualityProfile = QUALITY_PROFILES.high
let autoTier: QualityTier | undefined
let qualityCheck = 0
let slowSeconds = 0
const graphics = () => (engine ??= new Engine(canvas, true, { stencil: true, audioEngine: false }))

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Private mode or a blocked storage origin: keep the in-memory settings.
  }
}

function resolveProfile(): QualityProfile {
  if (settings.quality !== 'auto') return QUALITY_PROFILES[settings.quality]
  return QUALITY_PROFILES[autoTier ?? detectTier(engine?.getGlInfo().renderer ?? '')]
}

function applyQuality(profile: QualityProfile = resolveProfile()) {
  activeProfile = profile
  engine?.setHardwareScalingLevel(1 / profile.renderScale)
  match?.setQuality(profile)
}

// Reproducible QA maps can only participate in the local board.
const fixed = import.meta.env.DEV && new URLSearchParams(location.search).get('seed')
const testSeed = fixed && /^\d{1,10}$/.test(fixed) && Number(fixed) <= 0xffffffff ? Number(fixed) : undefined
let previewMap: Awaited<ReturnType<typeof prepareMap>>

function newSession(playerRole: Role = 'archer', mapSeed?: number) {
  const seed = testSeed ?? mapSeed ?? crypto.getRandomValues(new Uint32Array(1))[0]
  const graphicsEngine = graphics()
  const profile = resolveProfile()
  activeProfile = profile
  graphicsEngine.setHardwareScalingLevel(1 / profile.renderScale)
  return new MatchSession(seed, graphicsEngine, controls, sound, true, playerRole, undefined, profile)
}
const first = new FirstMatch(() => newSession('archer', previewMap?.seed))
const art = warmArt(graphics, async () => {
  if (first.status !== 'empty') return
  const map = testSeed === undefined ? await prepareMap() : undefined
  if (first.status !== 'empty') return
  previewMap = map
  first.begin()
})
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
  if (settings.quality === 'auto' && match.ready && now - qualityCheck >= 1000) {
    qualityCheck = now
    const fps = match.stats().fps
    if (fps > 0 && fps < 45) {
      slowSeconds++
      if (slowSeconds >= 3) {
        const next = lowerTier(activeProfile.tier)
        if (next) {
          autoTier = next
          applyQuality(QUALITY_PROFILES[next])
        }
        slowSeconds = 0
      }
    } else {
      slowSeconds = 0
    }
  }
  if (match.game.done) {
    state = 'results'
    match.stop()
    engine?.stopRenderLoop(frame)
    const ranks = match.game.rankings()
    sound.end(!ranks[0].id)
    screens.results(ranks, match.game.history, ranked)
  }
}

function pause() {
  if (launching) {
    launching.paused = true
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
  engine.resize()
  match.start()
  previous = performance.now()
  engine.runRenderLoop(frame)
}

async function start(role: Role) {
  if (state === 'playing' || launching) return
  const attempt = { paused: false }
  launching = attempt
  try {
    if (match && engine && state === 'results') releasePreviousArt = holdForRematch(engine)
    match?.dispose()
    match = undefined
    ranked = undefined
    screens.playing()
    loading.hidden = false
    controls.captureForStart()
    const draftId = previewMap?.draftId
    const ticket = testSeed === undefined ? await startRankedMatch(role, draftId) : undefined
    if (launching !== attempt) return
    launching = undefined
    ranked = ticket
    const draft = first.take()
    previewMap = undefined
    if (draft && (!ticket || draft.seed === ticket.seed)) {
      draft.setPlayerRole(role)
      draft.setQuality(activeProfile)
      match = draft
    } else {
      draft?.dispose()
      match = newSession(role, ticket?.seed)
    }
    applyQuality()
    match.recording = ticket?.recording
    match.reel = new Reel()
    match.reel.record(match.game)
    if (attempt.paused || document.hidden) {
      controls.stop()
      state = 'paused'
      loading.hidden = true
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
  }, activeProfile)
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
  launching = undefined
  ranked = undefined
  controls.stop()
  first.dispose()
  previewMap = undefined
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
      if (role) void start(role)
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
      slowSeconds = 0
      qualityCheck = 0
      applyQuality()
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
        qualityMode: settings.quality,
        quality: activeProfile.tier,
        renderScale: activeProfile.renderScale,
        ...match?.stats(),
      }),
      get game() {
        return match?.game
      },
    },
  })
  import.meta.hot?.dispose(() => {
    launching = undefined
    photographer?.dispose()
    first.dispose()
    releaseArt()
    match?.dispose()
    controls.dispose()
    sound.dispose()
    engine?.dispose()
  })
}
