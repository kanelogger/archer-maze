import { pickRole } from './pick-role.mjs'

// A controlled local photo sequence. One visible archer draws while
// another takes a lethal projectile. Never submit this fixture as a score.
export async function lastStand(page, capture) {
  const url = new URL(await page.url())
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Expected local development server')
  url.search = '?seed=3172742380'
  await page.goto(url.href)
  if (!await page.evaluate(() => window.__debug?.stats().state === 'home')) throw Error('Expected dev title')
  await page.click('role:button[name="开始游戏"]')
  await pickRole(page, 'archer')
  await page.waitForFunction(() => window.__debug?.game?.time > .35, undefined, { timeout: 18000 })
  try {
    await page.evaluate(() => {
      const g = __debug.game
      const [p, target, threat] = g.actors
      g.bots.update = () => new Map()
      g.tick = 60 * 286
      p.hp = 1
      const place = (a, d, angle) => Object.assign(a, {
        x: p.x + Math.sin(p.yaw + angle) * d, z: p.z + Math.cos(p.yaw + angle) * d,
        hp: 2, armor: 0, invulnerable: 0, respawn: 0, vx: 0, vz: 0, yaw: p.yaw + angle + Math.PI,
      })
      place(target, 3.55, .13)
      place(threat, 6, -.27)
      Object.assign(threat, { charging: true, charge: .5 })
      const step = g.step.bind(g)
      const trial = window.lastStand = { limit: g.tick + 24, hit: 0 }
      g.step = cmd => {
        if (g.tick >= trial.limit) {
          g.events.length = 0
          return
        }
        step(cmd)
        if (g.events.some(e => e.type === 'kill' && e.actor === 1)) trial.hit = g.tick
      }
      trial.shoot = () => {
        const dx = Math.sin(p.yaw + .13), dz = Math.cos(p.yaw + .13)
        g.arrows.push({
          id: 99999, owner: 0, age: .06, damage: 2, charged: true,
          x: target.x - dx * .95, y: 1.38, z: target.z - dz * .95,
          velocity: { x: dx * 48, y: 0, z: dz * 48 },
        })
      }
    })
    for (const ticks of [0, 3, 12, 24]) {
      await page.evaluate(n => {
        if (n === 3) {
          lastStand.shoot()
          lastStand.limit += 1 + n
        }
        if (n > 3) lastStand.limit = lastStand.hit + n
      }, ticks)
      await page.waitForFunction(() => __debug.game.tick === lastStand.limit, undefined, { timeout: 4000 })
      if (ticks && !await page.evaluate(n => __debug.game.tick - lastStand.hit === n && __debug.game.history.chain === 1, ticks))
        throw Error('Unexpected impact or chain timing')
      await capture(ticks)
    }
    return await page.evaluate(() => ({
      verdict: document.querySelector('.verdict').innerText,
      gap: document.querySelector('.level em').innerText,
      tick: lastStand.hit,
    }))
  } finally {
    await page.reload()
  }
}
