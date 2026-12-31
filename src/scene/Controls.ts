import { clamp, forward } from '../core/math'
import type { Actor, Command } from '../core/types'

const MIN_PITCH = -40 * (Math.PI / 180)
const MAX_PITCH = 25 * (Math.PI / 180)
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
  private jump = false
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

  start(actor: Actor, capture = true) {
    this.reset(actor)
    this.active = true
    if (capture) this.requestLock()
  }

  reset(actor: Actor, { keepView = false } = {}) {
    this.bow = actor.role === 'archer'
    const heldMap = keepView && this.mapExpanded
    this.clear(keepView && this.fallback)
    if (heldMap) this.keys.add('KeyM')
    this.yaw = actor.yaw
    this.pitch = actor.pitch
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
    const toward = forward(this.yaw)
    const f = Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS'))
    const r = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'))
    const length = Math.max(1, Math.hypot(f, r))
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
      move: {
        x: (f * toward.x + r * toward.z) / length || 0,
        z: (f * toward.z - r * toward.x) / length || 0,
      },
      yaw: this.yaw,
      pitch: this.pitch,
      draw: held || release,
      pressed,
      held,
      cancel,
      release,
      camera,
      ...(evade ? { evade } : {}),
      ...(jump ? { jump } : {}),
    }
  }

  private clear(keepDrag = false) {
    this.keys.clear()
    this.cancel = false
    this.evade = this.jump = false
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
      if (!event.repeat) this.jump = true
    } else if (event.code === 'KeyQ') {
      event.preventDefault()
      if (!event.repeat) this.evade = true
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
