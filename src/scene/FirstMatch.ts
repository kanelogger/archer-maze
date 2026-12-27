import type { MatchSession } from './MatchSession'

type Draft = Pick<MatchSession, 'prepare' | 'dispose'>

/**
 * One producer and one consumer. A play click always takes ownership
 * synchronously, including between two idle callbacks. No second draft
 * is built when the menu returns, and no input or audio starts here.
 */
export class FirstMatch<T extends Draft> {
  private idle?: number
  private draft?: T
  private state: 'empty' | 'preparing' | 'ready' | 'released' = 'empty'

  constructor(private create: () => T) {}

  get status() {
    return this.state
  }

  begin() {
    if (this.state !== 'empty' || !window.requestIdleCallback) return
    this.state = 'preparing'
    this.schedule()
  }

  private schedule() {
    this.idle = window.requestIdleCallback((deadline) => {
      this.idle = undefined
      if (this.state !== 'preparing') return
      try {
        if (!this.draft) this.draft = this.create()
        else if (this.draft.prepare(Math.max(1, Math.min(6, deadline.timeRemaining())))) {
          this.state = 'ready'
          return
        }
        this.schedule()
      } catch (error) {
        // A disconnected graphics device can recover before the click.
        // A fresh interactive attempt still follows the normal error path.
        this.dispose()
        console.warn('Menu preparation failed', error)
      }
    })
  }

  take() {
    this.state = 'released'
    if (this.idle !== undefined) window.cancelIdleCallback(this.idle)
    this.idle = undefined
    const draft = this.draft
    this.draft = undefined
    return draft
  }

  dispose() {
    this.take()?.dispose()
  }
}
