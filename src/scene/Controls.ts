import { clamp } from '../core/math'
import { commandFromKeys, MAX_PITCH, MIN_PITCH, type SoloInput } from '../core/soloReplay'
import type { Actor, Command } from '../core/types'

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyM'])

/** DOM events are sampled by the fixed-step simulation, including taps between ticks. */
export class Controls {
  private readonly canvas: HTMLCanvasElement
  private readonly pause: () => void
  private readonly listeners = new AbortController()
  private readonly keys = new Set<string>()
  private active = false
  private captured = false
  private retryAt = 0
  private bow = false
  private cancel = false
  private evade = false
  private stepKeys?: { f: number; r: number }
  private jump = false
  private jumpKeys?: { f:number; r:number }
  private held = false
  private pressed = false
  private released = false
  private drag?: { x: number; y: number }
  private yaw = 0
  private pitch = 0
  private speed = 1

  constructor(canvas: HTMLCanvasElement, pause: () => void) {
    this.canvas = canvas
    this.pause = pause
    const { signal } = this.listeners
    window.addEventListener('keydown', this.keyDown, { signal })
    window.addEventListener('keyup', (e) => this.keys.delete(e.code), { signal })
    window.addEventListener('blur', this.interrupt, { signal })
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) this.interrupt()
      },
      { signal },
    )
    document.addEventListener('pointerlockchange', this.lockChanged, { signal })
    document.addEventListener('pointerlockerror', this.lockFailed, { signal })
    canvas.addEventListener(
      'contextmenu',
      (e) => {
        if (this.active) e.preventDefault()
      },
      { signal },
    )
    canvas.addEventListener('mousedown', this.mouseDown, { signal })
    window.addEventListener('mouseup', this.mouseUp, { signal })
    document.addEventListener('mousemove', this.mouseMove, { signal })
  }

  get sensitivity() {
    return this.speed
  }
  set sensitivity(value: number) {
    this.speed = clamp(value, 0.25, 2.5)
  }
  get fallback() {
    return this.active && document.pointerLockElement !== this.canvas
  }
  get mapExpanded() {
    return this.keys.has('KeyM')
  }

  // Pointer lock requires a user gesture.
  captureForStart() {
    this.active = true
    this.requestLock()
  }

  start(actor: Actor, capture = true) {
    this.reset(actor)
    if (capture && !this.active) this.captureForStart()
    else this.active = true
  }

  reset(actor: Actor, { keepView = false } = {}) {
    this.bow = actor.role === 'archer'
    const heldMap = keepView && this.mapExpanded
    this.clear(keepView && this.fallback)
    if (heldMap) this.keys.add('KeyM')
    this.yaw = actor.yaw
    this.pitch = actor.pitch
  }

  // A local retake can begin halfway through a draw. Keep Shift and
  // mouse-up meaningful before the player physically presses again.
  reacquireDraw() {
    if (this.active && this.bow) this.held = true
  }

  // A click on the practice panel's explicit "挥刀接手" command is a
  // single physical tap. Resolve it at the next normal simulation step.
  tap() {
    if (!this.active) return
    this.pressed = this.released = true
  }

  stop() {
    this.active = this.captured = false
    this.clear()
    if (document.pointerLockElement === this.canvas) document.exitPointerLock()
  }

  dispose() {
    this.stop()
    this.listeners.abort()
  }

  read(camera?: Command['camera']): Command {
    return commandFromKeys(this.sample(), camera)
  }

  private direction() {
    return {
      f: Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS')),
      r: Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA')),
    }
  }

  sample(): SoloInput {
    // On a high-refresh display an entire A+Q tap can fall between two
    // simulation steps. Preserve the intended direction until consumed.
    const current=this.direction()
    const { f, r } = this.stepKeys ?? (current.f||current.r ? current : this.jumpKeys??current)
    this.jumpKeys = this.stepKeys = undefined
    const cancel = this.cancel
    const evade = this.evade
    const jump = this.jump
    this.cancel = this.evade = this.jump = false
    // A fresh click after lowering the bow can land inside the same
    // fixed tick. Consume the cancel first and leave that tap queued.
    const release = !cancel && this.released
    const pressed = !cancel && this.pressed
    const held = !cancel && this.held
    if (!cancel) this.pressed = this.released = false
    return {
      f, r, yaw: this.yaw, pitch: this.pitch,
      pressed, held, cancel, evade, jump, release,
    }
  }

  private clear(keepDrag = false) {
    this.keys.clear()
    this.cancel = false
    this.evade = this.jump = false
    this.stepKeys = this.jumpKeys = undefined
    this.held = this.pressed = this.released = false
    if (!keepDrag) this.drag = undefined
  }

  private interrupt = () => {
    if (!this.active) return
    this.stop()
    this.pause()
  }

  private keyDown = (event: KeyboardEvent) => {
    if (!this.active) return
    if (event.code === 'Escape' || event.key === 'Escape') {
      // Otherwise the same keystroke also cancels the just-opened pause dialog.
      event.preventDefault()
      this.retryAt = performance.now() + 1300
      this.interrupt()
    } else if (event.code === 'Space') {
      event.preventDefault()
      if (!event.repeat && !this.jump) {
        this.jump=true
        this.jumpKeys=this.direction()
      }
    } else if (event.code === 'KeyQ') {
      event.preventDefault()
      if (!event.repeat && !this.evade) {
        this.evade = true
        const dir = this.direction()
        if (dir.f || dir.r) this.stepKeys = dir
      }
    } else if ((event.code === 'ShiftLeft' || event.code === 'ShiftRight') && !event.repeat && this.bow && this.held) {
      event.preventDefault()
      this.cancel = true
      this.pressed = this.held = this.released = false
    } else if (KEYS.has(event.code)) {
      event.preventDefault()
      this.keys.add(event.code)
    }
  }

  private requestLock() {
    if (!this.fallback || !this.canvas.requestPointerLock || performance.now() < this.retryAt) return
    try {
      // Legacy browsers return void. Chromium may reject the promise after ESC.
      this.canvas.requestPointerLock()?.catch(this.lockFailed)
    } catch {
      this.lockFailed()
    }
  }

  private lockFailed = () => {
    if (this.fallback) this.retryAt = performance.now() + 1300
  }

  private lockChanged = () => {
    if (document.pointerLockElement === this.canvas) {
      if (!this.active) {
        document.exitPointerLock()
        return
      }
      this.captured = true
      this.drag = undefined
    } else if (this.captured) {
      // Browsers may consume the ESC key and only report lost pointer lock.
      this.retryAt = performance.now() + 1300
      this.interrupt()
    }
  }

  private mouseDown = (event: MouseEvent) => {
    if (!this.active) return
    event.preventDefault()
    if (event.button === 0) {
      this.held = true
      this.pressed = true
      if (!this.drag) this.requestLock()
    } else if (event.button === 2 && this.fallback) {
      this.drag = { x: event.clientX, y: event.clientY }
    }
  }

  private mouseUp = (event: MouseEvent) => {
    if (event.button === 0 && this.held) {
      this.held = false
      this.released = true
    }
    if (event.button === 2) this.drag = undefined
  }

  private mouseMove = (event: MouseEvent) => {
    if (!this.active) return
    let dx = event.movementX,
      dy = event.movementY
    if (this.fallback) {
      if (!this.drag) return
      dx = event.clientX - this.drag.x
      dy = event.clientY - this.drag.y
      this.drag.x = event.clientX
      this.drag.y = event.clientY
    }
    const radians = this.speed * 0.0027
    this.yaw += dx * radians
    this.pitch = clamp(this.pitch - dy * radians, MIN_PITCH, MAX_PITCH)
  }
}
