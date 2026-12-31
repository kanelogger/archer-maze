import { afterEach, expect, it, vi } from 'vitest'
import { GameSimulation } from '../core/GameSimulation'
import { Screens } from '../ui/Screens'

afterEach(() => vi.unstubAllGlobals())

// Exercise the actual keyboard handlers. Browser captures cover the dialog
// dimensions and focus indicator separately at desktop and portrait sizes.
function menus() {
  const action = vi.fn()
  const archer = { focus: vi.fn() }, assassin = { focus: vi.fn() }
  const roles = Object.assign(new EventTarget(), {
    style: { setProperty: vi.fn() },
    innerHTML: '',
    showModal: vi.fn(),
    querySelector: (selector: string) =>
      selector === '[data-role="archer"]' ? archer : selector === '[data-role="assassin"]' ? assassin : null,
  })
  const slider = { valueAsNumber: 0, oninput: null }
  const recap = {
    style: { setProperty: vi.fn() },
    querySelector: (selector: string) => selector === 'input' ? slider : {},
  }
  const panel = {
    innerHTML: '',
    showModal: vi.fn(),
    setAttribute: vi.fn(),
    querySelector: (selector: string) => selector === '.recap' ? recap : null,
    querySelectorAll: () => [],
  }
  const home = { querySelector: () => ({}) }
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    baseURI: 'http://localhost/game/',
    querySelector: (selector: string) => selector === '#panel' ? panel : selector === '#role-select' ? roles : home,
  }))
  const screens = new Screens({ volume: .73, muted: false, quality: 'balanced', sensitivity: 1.25 }, action)
  return { screens, archer, assassin, roles, panel, action }
}

it('allows horizontal and vertical role selection without starting a match on focus changes', () => {
  const { screens, roles, archer, assassin, action } = menus()
  screens.selectRole()
  expect(roles.showModal).toHaveBeenCalledOnce()
  for (const role of ['archer', 'assassin']) {
    expect(roles.innerHTML).toContain('data-role="' + role + '"')
    expect(roles.innerHTML).toContain('aria-describedby="' + role + '-info"')
  }
  const key = (key: string, extra = {}) =>
    roles.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...extra }))
  for (const k of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']) expect(key(k)).toBe(false)
  expect(key('ArrowLeft', { altKey: true })).toBe(true)
  expect(key('ArrowRight', { isComposing: true })).toBe(true)
  expect(key('Enter')).toBe(true)
  expect(archer.focus).toHaveBeenCalledTimes(2)
  expect(assassin.focus).toHaveBeenCalledTimes(2)
  expect(action).not.toHaveBeenCalled()
})

it('keeps the pause controls available during startup and exposes photography only when the match is ready', () => {
  const { screens, panel } = menus()
  screens.pause(false)
  expect(panel.innerHTML).toContain('data-action="resume" autofocus')
  expect(panel.innerHTML).not.toContain('data-action="camera"')
  screens.pause()
  expect(panel.innerHTML).toContain('data-action="camera"')
  expect(panel.innerHTML).toContain('aria-label="游戏音效"')
  expect(panel.innerHTML).toContain('value="balanced" selected')
  expect(panel.innerHTML).toContain('value="0.73"')
  expect(panel.innerHTML).toContain('value="1.25"')
})

it('shows only the round standings and recap tabs', () => {
  const { screens, panel } = menus()
  const game = new GameSimulation(42)
  screens.results([...game.actors.slice(1), game.actors[0]], game.history)
  expect(panel.innerHTML).toContain('本局第 8 名')
  expect(panel.innerHTML).toContain('aria-label="第 1 名"')
  for (const tab of ['standings', 'recap']) {
    expect(panel.innerHTML).toContain('id="tab-' + tab + '"')
    expect(panel.innerHTML).toContain('aria-controls="result-' + tab + '"')
  }
  expect(panel.innerHTML).toContain('data-action="camera"')
  expect(panel.innerHTML).not.toContain('leaderboard')
  expect(panel.innerHTML).not.toContain('排行榜')
  expect(panel.innerHTML).toContain('再来一局')
})
