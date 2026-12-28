// Dedicated ego-lite dev page. Test the actual CSS geometry through a
// sequence of resizes with a drawn bow, then release using the real mouse.
export async function sightLabel(page) {
  const url = new URL(await page.url())
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw Error('Expected local development host')
  const click = async (name) => {
    const line = (await page.snapshot()).split('\n').find((s) => s.includes('button[name="' + name + '"]'))
    const ref = line?.match(/@\d+/)?.[0]
    if (!ref) throw Error('Missing button ' + name)
    await page.click(ref)
  }
  url.search = '?seed=3172742380'
  await page.goto(url.href)
  const resize = (width, height) =>
    page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  await resize(1920, 1080)
  await click('开始游戏')
  await page.waitForFunction(
    () => !!document.querySelector('#role-select[open] [data-action="pick-role"][data-role="archer"]'),
    undefined,
    { timeout: 5000 },
  )
  {
    const line = (await page.snapshot()).split('\n').find((s) => /button\[name="[^"]*弓箭手/.test(s))
    const ref = line?.match(/@\d+/)?.[0]
    if (!ref) throw Error('Missing role button archer')
    await page.click(ref)
  }
  await page.waitForFunction(() => window.__debug.stats().time > 1)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => window.__debug.stats().state === 'paused')
  await page.evaluate(() => {
    const g = window.__debug.game,
      [p, near, far] = g.actors,
      i = g.maze.plazas[0]
    const x = ((i % 19) + 0.5) * 4.5,
      z = (Math.floor(i / 19) + 0.5) * 4.5
    g.bots.update = () => {
      for (const other of g.actors.slice(3)) other.respawn = 0.68
      return new Map()
    }
    g.crystals.length = g.orbs.length = g.arrows.length = 0
    for (const other of g.actors.slice(3)) {
      other.hp = 0
      other.respawn = 0.68
    }
    const living = { hp: 5, armor: 0, invulnerable: 0, charge: 0, respawn: 0, cooldown: 0 }
    Object.assign(p, living, { x, z, yaw: 0, pitch: -0.085 })
    Object.assign(near, living, {
      x: x + 0.86,
      z: z - 2.4,
      yaw: Math.PI * 0.5,
      pitch: 0,
      level: 6,
      scale: 1.5,
      radius: 0.63,
      height: 2.76,
      xp: 110,
    })
    Object.assign(far, living, {
      x: x + 0.86,
      z: z + 4.5,
      yaw: Math.PI,
      pitch: 0,
      scale: 1,
      radius: 0.42,
      height: 1.84,
      xp: 15,
      level: 1,
    })
  })
  await click('继续游戏')
  await page.waitForFunction(() => document.querySelector('.enemy.through:not([hidden])'))
  const rows = []
  await page.mouse.down({ button: 'left', label: '满蓄对准前方目标' })
  try {
    await page.waitForFunction(() => window.__debug.game.actors[0].charge >= 0.9)
    for (const [w, h] of [
      [1920, 1080],
      [1366, 768],
      [1024, 576],
      [800, 480],
      [1920, 1080],
    ]) {
      await resize(w, h)
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h])
      const t = await page.evaluate(() => window.__debug.game.tick)
      await page.waitForFunction((t) => window.__debug.game.tick >= t + 4, t)
      const view = await page.evaluate(() => {
        const tag = document.querySelector('.enemy.through:not([hidden])')
        if (!tag) throw Error('No bearing label at ' + innerWidth)
        const stem = tag.querySelector('em')
        const bounds = stem.getBoundingClientRect()
        const style = getComputedStyle(stem)
        const transform = new DOMMatrixReadOnly(style.transform)
        const arrow = parseFloat(getComputedStyle(stem, '::after').borderTopWidth)
        const reach = parseFloat(style.height) / 2 + arrow
        const dx = (bounds.left + bounds.right - innerWidth) / 2 + transform.c * reach
        const dy = (bounds.top + bounds.bottom - innerHeight) / 2 + transform.d * reach
        const tip = Math.hypot(dx, dy)
        const ring = (document.querySelector('.crosshair svg').getBoundingClientRect().width * 25.25) / 60
        const target = window.__debug.game.actors[2]
        return {
          width: innerWidth,
          height: innerHeight,
          name: tag.querySelector('b').textContent,
          expected: target.name,
          tip,
          ring,
          gap: tip - ring,
        }
      })
      rows.push(view)
      if (view.name !== view.expected || !(view.gap > 5 && view.gap < 11)) throw Error(JSON.stringify(view))
    }
  } finally {
    await page.mouse.up({ button: 'left', label: '松弦并核对命中' })
  }
  await page.waitForFunction(
    () => window.__debug.game.history.shots > 0 && window.__debug.game.actors[0].cooldown === 0,
  )
  const hp = await page.evaluate(() => window.__debug.game.actors.slice(0, 3).map((a) => a.hp))
  if (hp.join(',') !== '5,5,4') throw Error('Unexpected impact: ' + hp)
  await page.evaluate(() => (window.__debug.game.actors[1].x += 2.3))
  await page.waitForFunction(() => !document.querySelector('.enemy.through:not([hidden])'))
  await page.keyboard.press('Escape')
  return { rows, hp }
}
