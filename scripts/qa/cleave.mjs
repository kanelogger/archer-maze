import { pickRole } from './pick-role.mjs'

// Run on a disposable local development tab. This deliberately places
// three stationary targets. Full live matches use player-input.ts instead.
export async function cleave(page, capture = async () => {}) {
  const url = new URL(await page.url())
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Expected a local development tab')
  url.search = '?seed=3172742380'
  await page.goto(url.href)
  if (!await page.evaluate(() => window.__debug?.stats().state === 'home')) throw Error('Expected dev title')
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  const click = async name => {
    const snap = await page.snapshot()
    const row = snap.split('\n').find(r => r.includes('button[') && r.includes('="' + name + '"'))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw Error(snap)
    await page.click(ref)
  }
  await click('开始游戏')
  await pickRole(page, 'assassin')
  await page.waitForFunction(() => window.__debug?.stats().time > .35, undefined, { timeout: 18000 })
  await page.evaluate(() => {
    const g = __debug.game, p = g.actors[0]
    const step = g.step.bind(g)
    const trial = window.exchange = { distances: [3.52, 3.56, 3.7], freeze: -1, hits: [] }
    g.bots.update = () => new Map()
    for (const [index, d] of trial.distances.entries()) {
      const angle = p.yaw + [-.38, .15, .44][index]
      Object.assign(g.actors[index + 1], {
        x: p.x + Math.sin(angle) * d, z: p.z + Math.cos(angle) * d,
        yaw: angle + Math.PI, hp: 5, invulnerable: 0, respawn: 0, vx: 0, vz: 0, armor: 0,
      })
    }
    g.step = cmd => {
      if (trial.freeze >= 0 && g.tick >= trial.freeze) {
        g.events.length = 0
        return
      }
      step(cmd)
      if (g.events.some(e => e.type === 'slash')) {
        trial.freeze = g.tick + 6
        trial.hits = g.events.filter(e => e.type === 'hurt').map(e => e.actor)
      }
    }
  })
  try {
    await page.waitForFunction(() =>
      document.querySelectorAll('.enemy.in-reach:not([hidden])').length === 2 &&
      !!document.querySelector('.crosshair.assassin.target'))
    await capture('range')
    await page.mouse.click(718, 450, { label: '双刃顺劈测试' })
    await page.waitForFunction(() => exchange.freeze === __debug.game.tick)
    const result = await page.evaluate(() => ({
      ...exchange,
      hp: __debug.game.actors.slice(1, 4).map(a => a.hp),
      cooldown: Number(document.querySelector('.crosshair').style.getPropertyValue('--recovery')),
      actions: __debug.game.history.slashes,
      tags: document.querySelectorAll('.enemy.in-reach:not([hidden])').length,
    }))
    await capture('cleave')
    if (result.hits.join() !== '1,2' || result.hp.join() !== '3,3,5' ||
        result.actions !== 1 || result.tags !== 2 || Math.abs(result.cooldown - .75) > .001)
      throw Error(JSON.stringify(result))
    return result
  } finally {
    await page.reload()
  }
}
