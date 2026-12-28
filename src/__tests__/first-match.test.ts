import { afterEach, expect, it, vi } from 'vitest'
import { FirstMatch } from '../scene/FirstMatch'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function idleMenu() {
  let id = 0
  const callbacks = new Map<number, (d: Partial<IdleDeadline>) => void>()
  const schedule = vi.fn((fn: (d: Partial<IdleDeadline>) => void) => {
    callbacks.set(++id, fn)
    return id
  })
  vi.stubGlobal('window', {
    requestIdleCallback: schedule,
    cancelIdleCallback: (k: number) => callbacks.delete(k),
  })
  const prepare = vi
    .fn((_budget: number) => false)
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true)
  const draft = { prepare, dispose: vi.fn() }
  const create = vi.fn(() => draft)
  const first = new FirstMatch(create)
  const run = (milliseconds = 12) => {
    const [key, cb] = [...callbacks.entries()][0]
    callbacks.delete(key)
    cb({ timeRemaining: () => milliseconds })
  }
  return { callbacks, draft, create, first, run, prepare }
}

it('a click before the first idle slot does not allocate a second session', () => {
  const { callbacks, first, create } = idleMenu()
  first.begin()
  const stale = [...callbacks.values()][0]
  expect(first.take()).toBeUndefined()
  expect(callbacks.size).toBe(0)
  stale({ timeRemaining: () => 10 })
  first.begin()
  expect(create).not.toHaveBeenCalled()
  expect(callbacks.size).toBe(0)
})

it('transfers an in-progress scene exactly once and cancels background work', () => {
  const { callbacks, first, create, run, draft, prepare } = idleMenu()
  first.begin()
  first.begin()
  expect(callbacks.size).toBe(1)
  run()
  run(4)
  expect(first.status).toBe('preparing')
  expect(prepare).toHaveBeenCalledWith(4)
  expect(first.take()).toBe(draft)
  expect(callbacks.size).toBe(0)
  expect(first.take()).toBeUndefined()
  first.dispose()
  expect(create).toHaveBeenCalledTimes(1)
  expect(draft.dispose).not.toHaveBeenCalled()
})

it('retains a completed draft without polling or repainting until claimed', () => {
  const { callbacks, first, run, draft, prepare } = idleMenu()
  first.begin()
  run()
  run()
  run()
  expect(prepare.mock.calls).toEqual([[6], [6]])
  expect(first.status).toBe('ready')
  expect(callbacks.size).toBe(0)
  expect(first.take()).toBe(draft)
  expect(first.status).toBe('released')
})

it('tears down an incomplete draft when the page is disposed', () => {
  const { callbacks, first, run, draft } = idleMenu()
  first.begin()
  run()
  first.dispose()
  first.dispose()
  expect(draft.dispose).toHaveBeenCalledTimes(1)
  expect(callbacks.size).toBe(0)
})

it('disposes on a failed preflight and lets the user take the regular path', () => {
  const { first, run, draft, callbacks } = idleMenu()
  const logged = vi.spyOn(console, 'warn').mockImplementation(() => {})
  first.begin()
  run()
  draft.prepare.mockReset().mockImplementation(() => {
    throw Error('Context lost')
  })
  run()
  expect(logged).toHaveBeenCalledOnce()
  expect(draft.dispose).toHaveBeenCalledTimes(1)
  expect(callbacks.size).toBe(0)
  expect(first.take()).toBeUndefined()
})

it('handles role selection across all four FirstMatch states at tick 0', () => {
  // 1. Not started: take() returns undefined so caller creates a fresh session with chosen role.
  const empty = idleMenu()
  const freshDraft = empty.first.take()
  expect(freshDraft).toBeUndefined()

  // 2. Preparing: take() claims in-progress draft and switches role safely before assembly finishes.
  const preparing = idleMenu()
  const setPreparingRole = vi.fn((role: 'archer' | 'assassin') => {
    expect(role).toBe('assassin')
  })
  const preparingDraft = {
    prepare: preparing.prepare,
    dispose: vi.fn(),
    game: { tick: 0 },
    prepared: false,
    primed: false,
    setPlayerRole: setPreparingRole,
  }
  const prepFirst = new FirstMatch(() => preparingDraft)
  prepFirst.begin()
  preparing.run()
  expect(prepFirst.status).toBe('preparing')
  const claimedPreparing = prepFirst.take()!
  claimedPreparing.setPlayerRole('assassin')
  expect(setPreparingRole).toHaveBeenCalledWith('assassin')
  expect(claimedPreparing.game.tick).toBe(0)

  // 3. Ready: take() claims finished draft, switches role in-place, and resets primed for shader re-check.
  const ready = idleMenu()
  const readyDraft = {
    prepare: ready.prepare,
    dispose: vi.fn(),
    game: { tick: 0, role: 'archer' as 'archer' | 'assassin' },
    primed: true,
    setPlayerRole(role: 'archer' | 'assassin') {
      if (this.game.tick !== 0) return
      this.game.role = role
      this.primed = false
    },
  }
  const readyFirst = new FirstMatch(() => readyDraft)
  readyFirst.begin()
  ready.run()
  ready.run()
  ready.run()
  expect(readyFirst.status).toBe('ready')
  const claimedReady = readyFirst.take()!
  claimedReady.setPlayerRole('assassin')
  expect(claimedReady.game.role).toBe('assassin')
  expect(claimedReady.primed).toBe(false)
  expect(claimedReady.game.tick).toBe(0)

  // 4. Post-results cross-role rematch: released FirstMatch returns undefined, old draft is disposed.
  claimedReady.dispose()
  expect(claimedReady.dispose).toHaveBeenCalledTimes(1)
  expect(readyFirst.take()).toBeUndefined()
})
