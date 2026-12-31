import { afterEach, expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { SoundEngine } from '../audio/SoundEngine'
import { MATCH_TIME, STEP } from '../config/balance'
import { createActor } from '../core/combat'
import { Controls } from '../scene/Controls'
import { MatchSession } from '../scene/MatchSession'

// Keep the real match loop, camera, input events and simulation, without
// needing a DOM layout or GPU resources for this input/lifecycle suite.
vi.mock('../scene/WorldScene', () => ({
  WorldScene: class {
    private stages = 2
    prepare() {
      return --this.stages <= 0
    }
    step() {}
    event() {}
    render() {}
  },
}))
vi.mock('../ui/HudOverlay', () => ({
  HudOverlay: class {
    event() {}
    render() {}
    dispose() {}
  },
}))

const camera = { x: 0, y: 2, z: 0 }
const actor = createActor(0, '测试', camera, 0)
const fire = (target: EventTarget, type: string, fields = {}) =>
  target.dispatchEvent(Object.assign(new Event(type), fields))

function setup() {
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    pointerLockElement: null as EventTarget | null,
    exitPointerLock() {
      this.pointerLockElement = null
      fire(page, 'pointerlockchange')
    },
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', page)
  const canvas = Object.assign(new EventTarget(), {
    requestPointerLock: vi.fn(() => {
      page.pointerLockElement = canvas
      fire(page, 'pointerlockchange')
      return Promise.resolve()
    }),
  })
  const pause = vi.fn()
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, pause)
  return { controls, pause, canvas, page }
}

afterEach(() => vi.unstubAllGlobals())

it.each([0, 1, 2])(
  'hands off the idle scene at stage %i without starting audio, input or simulation',
  (n) => {
    const { controls, canvas, page } = setup()
    const engine = new NullEngine()
    const sound = new SoundEngine()
    const start = vi.spyOn(sound, 'start')
    const session = new MatchSession(77, engine, controls, sound, true)
    try {
      const draw = vi.spyOn(engine.scenes[0], 'render')
      for (let i = 0; i < n; i++) session.prepare(Infinity)
      expect(session.game.tick).toBe(0)
      expect(start).not.toHaveBeenCalled()
      expect(draw).not.toHaveBeenCalled()
      expect(page.pointerLockElement).toBeNull()
      session.start()
      expect(start).toHaveBeenCalledOnce()
      expect(page.pointerLockElement).toBe(canvas)
      const x = session.game.actors[0].x
      fire(window, 'keydown', { code: 'KeyD' })
      for (let i = 0; i < 6 && !session.ready; i++) session.warmUp()
      expect(session.ready).toBe(true)
      expect(session.game.tick).toBe(0)
      session.frame(STEP)
      expect(session.game.tick).toBe(1)
      expect(session.game.actors[0].x).toBe(x)
      expect(engine.scenes).toHaveLength(1)
    } finally {
      session.dispose()
      controls.dispose()
      engine.dispose()
    }
  },
)

it('expands the map only while M is held and resets it on pause', () => {
  const { controls } = setup()
  controls.start(actor)
  fire(window, 'keydown', { code: 'KeyM' })
  expect(controls.mapExpanded).toBe(true)
  expect(controls.read().move).toEqual({ x: 0, z: 0 })
  fire(window, 'keyup', { code: 'KeyM' })
  expect(controls.mapExpanded).toBe(false)
  fire(window, 'keydown', { code: 'KeyM' })
  fire(window, 'blur')
  expect(controls.mapExpanded).toBe(false)
  controls.dispose()
})

it('does not reopen a map released during spectating or carry it through a new session', () => {
  const { controls, page, canvas } = setup()
  try {
    controls.start(actor)
    expect(page.pointerLockElement).toBe(canvas)
    fire(window, 'keydown', { code: 'KeyM' })
    controls.reset(actor, { keepView: true })
    expect(controls.mapExpanded).toBe(true)
    fire(window, 'keyup', { code: 'KeyM' })
    controls.reset(actor, { keepView: true })
    expect(controls.mapExpanded).toBe(false)
    fire(window, 'keydown', { code: 'KeyM' })
    controls.stop()
    controls.start(actor)
    expect(controls.mapExpanded).toBe(false)
  } finally {
    controls.dispose()
  }
})

it('clears loading-overlay inputs exactly once without releasing pointer lock', () => {
  const { controls, canvas, page, pause } = setup()
  const engine = new NullEngine()
  const session = new MatchSession(1, engine, controls, new SoundEngine())
  try {
    const player = session.game.actors[0]
    const { x, z, yaw, pitch } = player
    session.start()
    session.warmUp()
    expect(session.ready).toBe(false)
    fire(window, 'keydown', { code: 'KeyW' })
    fire(canvas, 'mousedown', { button: 0 })
    fire(window, 'mouseup', { button: 0 })
    fire(page, 'mousemove', { movementX: 155, movementY: -185 })
    session.warmUp()
    expect(session.ready).toBe(true)
    expect(session.game.tick).toBe(0)
    session.frame(STEP)
    expect(player).toMatchObject({ x, z, yaw, pitch, charging: false, cooldown: 0 })
    expect(session.game.arrows).toHaveLength(0)
    expect(page.pointerLockElement).toBe(canvas)
    expect(canvas.requestPointerLock).toHaveBeenCalledTimes(1)
    expect(pause).not.toHaveBeenCalled()
    fire(canvas, 'mousedown', { button: 0 })
    fire(window, 'mouseup', { button: 0 })
    session.warmUp()
    session.frame(STEP)
    expect(session.game.events.some((e) => e.type === 'shot' && e.actor === 0)).toBe(true)
  } finally {
    session.dispose()
    controls.dispose()
    engine.dispose()
  }
})

it('keeps a held map and right-drag through death and respawn but clears both on blur', () => {
  const { controls, canvas, page, pause } = setup()
  canvas.requestPointerLock.mockRejectedValue(new DOMException('denied', 'SecurityError'))
  const engine = new NullEngine()
  const session = new MatchSession(1, engine, controls, new SoundEngine())
  try {
    const game = session.game,
      player = game.actors[0]
    session.start()
    session.warmUp()
    session.warmUp()
    fire(canvas, 'mousedown', { button: 2, clientX: 100, clientY: 10 })
    fire(window, 'keydown', { code: 'KeyM' })
    fire(canvas, 'mousedown', { button: 0 })
    player.hp = 1
    game.arrows.push({
      id: 101,
      owner: 1,
      x: player.x,
      y: 1,
      z: player.z,
      age: 0,
      damage: 1,
      velocity: { x: 0, y: 0, z: 10 },
    })
    session.frame(STEP)
    expect(player.hp).toBe(0)
    expect(controls.mapExpanded).toBe(true)
    fire(page, 'mousemove', { clientX: 400, clientY: 80 })
    fire(window, 'keydown', { code: 'KeyW' })
    fire(canvas, 'mousedown', { button: 0 })
    fire(window, 'mouseup', { button: 0 })
    player.respawn = STEP
    session.frame(STEP)
    expect(player.hp).toBeGreaterThan(0)
    expect(controls.mapExpanded).toBe(true)
    const { yaw, x, z } = player
    fire(page, 'mousemove', { clientX: 420, clientY: 80 })
    session.frame(STEP)
    expect(player.yaw).toBeCloseTo(yaw + 20 * 0.0027)
    expect(player).toMatchObject({ x, z, charging: false, cooldown: 0 })
    expect(player.invulnerable).toBeGreaterThan(0)
    fire(window, 'blur')
    expect(controls.mapExpanded).toBe(false)
    expect(pause).toHaveBeenCalledTimes(1)
    session.stop()
    session.start()
    fire(page, 'mousemove', { clientX: 480, clientY: 110 })
    expect(controls.read().yaw).toBe(player.yaw)
  } finally {
    session.dispose()
    controls.dispose()
    engine.dispose()
  }
})

it('samples normalized movement, both edges of a quick shot, and clears state on blur', () => {
  const { controls, canvas, pause } = setup()
  fire(window, 'keydown', { code: 'KeyA' })
  expect(controls.read().move.x).toBe(0)
  controls.start(actor)
  fire(window, 'keydown', { code: 'KeyD' })
  fire(window, 'keydown', { code: 'KeyW' })
  fire(canvas, 'mousedown', { button: 0 })
  fire(window, 'mouseup', { button: 0 })
  const tap = controls.read()
  expect(tap.move.x).toBeCloseTo(Math.SQRT1_2)
  expect(tap.move.z).toBeCloseTo(Math.SQRT1_2)
  expect(tap.draw && tap.release).toBe(true)
  expect(tap.pressed).toBe(true)
  expect(tap.held).toBe(false)
  const afterTap = controls.read()
  expect(afterTap.release).toBe(false)
  expect(afterTap.pressed).toBe(false)
  expect(afterTap.held).toBe(false)
  fire(canvas, 'mousedown', { button: 0 })
  expect(controls.read()).toMatchObject({ draw: true, pressed: true, held: true, release: false })
  expect(controls.read()).toMatchObject({ draw: true, pressed: false, held: true, release: false })
  fire(window, 'mouseup', { button: 0 })
  expect(controls.read()).toMatchObject({ draw: true, pressed: false, held: false, release: true })
  expect(controls.read()).toMatchObject({ draw: false, pressed: false, held: false, release: false })
  fire(canvas, 'mousedown', { button: 0 })
  fire(window, 'blur')
  expect(controls.read()).toMatchObject({
    draw: false,
    pressed: false,
    held: false,
    release: false,
    move: { x: 0, z: 0 },
  })
  expect(pause).toHaveBeenCalledTimes(1)
  controls.dispose()
})

it('handles native ESC, drag fallback during cooldown, and a later successful retry', () => {
  let now = 0
  vi.stubGlobal('performance', { now: () => now })
  const { controls, canvas, pause, page } = setup()
  controls.start(actor)
  fire(page, 'mousemove', { movementX: 10, movementY: -1000 })
  expect(controls.read().pitch).toBeCloseTo((25 * Math.PI) / 180)
  page.exitPointerLock()
  expect(pause).toHaveBeenCalledTimes(1)
  controls.start(actor)
  expect(controls.fallback).toBe(true)
  fire(page, 'mousemove', { movementX: 100, movementY: 100 })
  expect(controls.read().yaw).toBe(0)
  fire(canvas, 'mousedown', { button: 2, clientX: 5, clientY: 10 })
  fire(page, 'mousemove', { clientX: 20, clientY: 500 })
  const drag = controls.read()
  expect(drag.yaw).toBeGreaterThan(0)
  expect(drag.pitch).toBeCloseTo((-40 * Math.PI) / 180)
  fire(window, 'mouseup', { button: 2 })
  now = 1500
  fire(canvas, 'mousedown', { button: 0 })
  expect(controls.fallback).toBe(false)
  controls.stop()
  expect(pause).toHaveBeenCalledTimes(1)
  controls.dispose()
})

it('catches both forms of lock denial and stops on hidden tabs', async () => {
  const { controls, canvas, pause, page } = setup()
  const denied = new DOMException('no lock', 'SecurityError')
  canvas.requestPointerLock.mockRejectedValueOnce(denied)
  controls.start(actor)
  await Promise.resolve()
  fire(page, 'pointerlockerror')
  expect(controls.fallback).toBe(true)
  page.hidden = true
  fire(page, 'visibilitychange')
  expect(pause).toHaveBeenCalledTimes(1)
  controls.dispose()
  const second = setup()
  second.canvas.requestPointerLock.mockImplementationOnce(() => {
    throw denied
  })
  second.controls.start(actor)
  expect(second.controls.fallback).toBe(true)
  const esc = Object.assign(new Event('keydown', { cancelable: true }), { code: 'Escape' })
  window.dispatchEvent(esc)
  expect(esc.defaultPrevented).toBe(true)
  second.controls.dispose()
  expect(second.pause).toHaveBeenCalledTimes(1)
})

it.each(['ShiftLeft', 'ShiftRight'])('lowers the bow with %s without shooting or evading, retaining movement and the next tap', code => {
  const { controls, canvas } = setup()
  controls.start(actor)
  fire(window, 'keydown', { code: 'KeyW' })
  fire(canvas, 'mousedown', { button: 0 })
  expect(controls.read().draw).toBe(true)
  fire(window, 'keydown', { code })
  fire(window, 'mouseup', { button: 0 })
  fire(canvas, 'mousedown', { button: 0 })
  fire(window, 'mouseup', { button: 0 })
  const lowered = controls.read()
  expect(lowered).toMatchObject({ cancel: true, held: false, release: false, move: { x: 0, z: 1 } })
  expect(lowered.evade).toBeFalsy()
  expect(controls.read()).toMatchObject({ cancel: false, draw: true, release: true })
  controls.reset({ ...actor, role: 'assassin' })
  fire(canvas, 'mousedown', { button: 0 })
  fire(window, 'keydown', { code })
  const attack = controls.read()
  expect(attack).toMatchObject({ cancel: false, held: true })
  expect(attack.evade).toBeFalsy()
  controls.dispose()
})

it.each(['archer', 'assassin'] as const)('samples Q and Space once per press while the %s holds attack', role => {
  const {controls,canvas}=setup()
  controls.start(createActor(0,'甲',{x:12,z:14},0,role))
  fire(canvas,'mousedown',{button:0})
  fire(window,'keydown',{code:'KeyQ',repeat:false})
  expect(controls.read()).toMatchObject({evade:true,draw:true,cancel:false})
  expect(controls.read().evade).toBeFalsy()
  fire(window,'keydown',{code:'KeyQ',repeat:true})
  expect(controls.read().evade).toBeFalsy()
  fire(window,'keydown',{code:'KeyQ',repeat:false})
  expect(controls.read().evade).toBe(true)
  fire(window,'keydown',{code:'Space',repeat:false})
  expect(controls.read()).toMatchObject({jump:true,draw:true})
  fire(window,'keydown',{code:'Space',repeat:true})
  expect(controls.read().jump).toBeFalsy()
  fire(window,'keydown',{code:'Space',repeat:false})
  controls.stop()
  expect(controls.read().jump).toBeFalsy()
  controls.dispose()
})

it.each(['archer', 'assassin'] as const)('finishes a local %s match with pauses using DOM input', role => {
  const { controls, canvas, page } = setup()
  const engine = new NullEngine()
  const session = new MatchSession(42, engine, controls, new SoundEngine(), false, role)
  try {
    // Same fixed step, camera and controls as solo. Only skip painting.
    vi.spyOn(session, 'render').mockImplementation(() => {})
    session.start()
    expect(canvas.requestPointerLock).toHaveBeenCalledTimes(1)
    const game = session.game
    while (!game.done) {
      const t = game.tick
      if (t === 15 || t === 6501) {
        session.stop()
        session.start()
      }
      if (t % 90 === 0) {
        fire(window, 'keydown', { code: 'KeyW' })
        fire(canvas, 'mousedown', { button: 0 })
      }
      if (t % 180 === 35) fire(window, 'keydown', { code: 'ShiftLeft' })
      if (t % 90 === 60) fire(window, 'mouseup', { button: 0 })
      if (t % 200 === 1) fire(window, 'keydown', { code: 'KeyQ' })
      if (t % 153 === 82) fire(window, 'keydown', { code: 'Space' })
      if (t % 14 === 3) fire(page, 'mousemove', { movementX: 13, movementY: t % 4 === 3 ? 2 : -2 })
      session.frame(STEP)
    }
    session.stop()
    expect(game.time).toBe(MATCH_TIME)
    expect(game.history.shots + game.history.slashes).toBeGreaterThan(50)
    const player = game.actors[0]
    expect(game.rankings()).toContain(player)
    expect(game.history.role).toBe(role)
    expect(game.history.series[0][MATCH_TIME]).toBe(player.xp)
  } finally {
    session.dispose()
    controls.dispose()
    engine.dispose()
  }
})

it('keeps the direction of a whole movement and Q tap between steps, including after key-up',()=>{
  const {controls}=setup()
  controls.start(actor)
  fire(window,'keydown',{code:'KeyA'})
  fire(window,'keydown',{code:'KeyW'})
  fire(window,'keydown',{code:'KeyQ'})
  fire(window,'keyup',{code:'KeyQ'})
  fire(window,'keyup',{code:'KeyA'})
  fire(window,'keyup',{code:'KeyW'})
  expect(controls.sample()).toMatchObject({evade:true,f:1,r:-1})
  expect(controls.sample()).toMatchObject({evade:false,f:0,r:0})
  fire(window,'keydown',{code:'KeyQ'})
  fire(window,'keydown',{code:'KeyD'})
  expect(controls.sample()).toMatchObject({evade:true,r:1})
  fire(window,'keydown',{code:'KeyQ'})
  controls.stop()
  controls.start(actor,false)
  expect(controls.sample()).toMatchObject({evade:false,f:0,r:0})
  controls.dispose()
})

it('keeps the direction pressed with Space if the entire wall plant falls between samples',()=>{
  const {controls}=setup()
  controls.start(actor)
  const tap=(code:string)=>{fire(window,'keydown',{code});fire(window,'keyup',{code})}
  fire(window,'keydown',{code:'KeyW'})
  tap('Space')
  fire(window,'keyup',{code:'KeyW'})
  expect(controls.sample()).toMatchObject({jump:true,f:1,r:0})
  expect(controls.sample()).toMatchObject({jump:false,f:0,r:0})
  fire(window,'keydown',{code:'KeyA'})
  tap('Space')
  fire(window,'keyup',{code:'KeyA'})
  fire(window,'keydown',{code:'KeyD'})
  expect(controls.sample()).toMatchObject({jump:true,r:1})
  tap('Space')
  controls.stop()
  controls.start(actor,false)
  expect(controls.sample()).toMatchObject({jump:false,f:0,r:0})
  controls.dispose()
})
