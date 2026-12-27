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
