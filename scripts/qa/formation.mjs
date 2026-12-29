import { pickRole } from './pick-role.mjs'

// Local, posed comparisons only. Keep the real camera, meshes, lighting,
// character collisions, HUD and draw code. Discard the match afterwards.
export async function formation(page, capture) {
  const url = new URL(await page.url())
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Expected local development server')
  url.search = '?seed=42'
  await page.goto(url.href)
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1680, height: 945, deviceScaleFactor: 1, mobile: false,
  })
  if (!await page.evaluate(() => window.__debug?.stats().state === 'home')) throw Error('Expected dev title')
  await page.click('role:button[name="开始游戏"]')
  await pickRole(page, 'archer')
  try {
    await page.waitForFunction(() => window.__debug.game?.time > .2, undefined, { timeout: 18000 })
    await page.evaluate(() => {
      const g = __debug.game, hero = g.actors[0]
      const step = g.step.bind(g)
      g.bots.update = () => new Map()
      g.orbs.length = g.crystals.length = g.arrows.length = 0
      g.step = cmd => step({ ...cmd, yaw: 0, pitch: hero.pitch })
      window.lineup = mode => {
        const faces = mode === 'faces'
        const feet = mode === 'boots'
        const x = 56.25, z = 23.05
        Object.assign(hero, { x, z, yaw: 0, pitch: feet ? -.49 : faces ? -.09 : -.13 })
        const depth = feet ? 2.6 : faces ? 1.74 : 4.69
        // Put all three boot cuts in the middle of the ankle photograph.
        const order = feet ? [2, 3, 4, 1, 5, 6, 7] : [1, 2, 3, 4, 5, 6, 7]
        for (const a of g.actors.slice(1)) {
          const offset = faces ? (a.id - 2) * 1.15 : (order.indexOf(a.id) - 3) * (feet ? 1.03 : 1.32)
          Object.assign(a, {
            x: x + offset, z: z + depth, yaw: (mode === 'back' ? 0 : Math.PI) + Math.atan2(offset, depth),
            pitch: -.06, hp: 5, vx: 0, vz: 0, invulnerable: 0, charging: false, respawn: 0,
          })
        }
        for (const a of g.actors) {
          if (g.maze.walls[19 * Math.floor(a.z / 4.5) + Math.floor(a.x / 4.5)])
            throw Error('Formation intersects masonry')
        }
        return g.tick + 35
      }
    })
    const place = async mode => {
      const tick = await page.evaluate(m => window.lineup(m), mode)
      await page.waitForFunction(t => __debug.game.tick >= t, tick)
    }
    for (const mode of ['front', 'back', 'boots', 'faces']) {
      await place(mode)
      await capture(mode)
      if (mode === 'boots') {
        const panels = await page.evaluate(() => ({
          clock: document.querySelector('.score').classList.contains('yielding'),
          tips: getComputedStyle(document.querySelector('.goal-tip')).visibility === 'hidden',
          radar: getComputedStyle(document.querySelector('.radar')).opacity,
        }))
        if (!panels.clock || !panels.tips || Number(panels.radar) > .3)
          throw Error('Covered close opponent: ' + JSON.stringify(panels))
        await page.keyboard.down('m')
        try {
          await page.waitForFunction(() => document.querySelector('.intel.expanded') &&
            getComputedStyle(document.querySelector('.radar')).opacity === '1')
        } finally {
          await page.keyboard.up('m')
        }
      }
    }
    const read = () => page.evaluate(() => ({
      visible: getComputedStyle(document.querySelector('.standings')).visibility === 'visible',
      rank: document.querySelector('.map-key b').innerText,
      expected: '第' + (__debug.game.rankings().findIndex(a => !a.id) + 1) + '名',
    }))
    const near = await read()
    await page.keyboard.down('m')
    try {
      await page.waitForFunction(() => document.querySelector('.intel.expanded'))
    } finally {
      await page.keyboard.up('m')
    }
    await page.waitForFunction(() => document.querySelector('.standings.compact'))
    const restored = await read()
    await place('front')
    const far = await read()
    if (near.visible || restored.visible || near.rank !== near.expected || restored.rank !== restored.expected || !far.visible)
      throw Error(JSON.stringify({ near, restored, far }))
    return { near, restored, far }
  } finally {
    await page.reload()
  }
}

// Count actual element-buffer writes as a target moves past the detail
// boundary. This runs on a disposable local dev session, never on a saved game.
export async function detailBoundary(page) {
  const url = new URL(await page.url())
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Expected local development server')
  url.search = '?seed=42'
  await page.goto(url.href)
  if (!await page.evaluate(() => window.__debug?.stats().state === 'home')) throw Error('Expected dev title')
  await page.click('role:button[name="开始游戏"]')
  await pickRole(page, 'archer')
  try {
    await page.waitForFunction(() => window.__debug.game?.time > .35, undefined, { timeout: 18000 })
    const report = await page.evaluate(async () => {
      const g = __debug.game
      const [hero, other] = g.actors
      g.bots.update = () => new Map()
      g.orbs.length = g.crystals.length = g.arrows.length = 0
      Object.assign(hero, { x: 56.25, z: 23.05 })
      Object.assign(other, { x: hero.x, z: hero.z + 7.9, yaw: Math.PI })
      for (const a of g.actors.slice(2)) Object.assign(a, { x: 11 + 2*a.id, z: 6.75 })
      const draw = () => new Promise(resolve => requestAnimationFrame(resolve))
      for (let i = 0; i < 12; i++) await draw()
      const gl = document.querySelector('#world').getContext('webgl2')
      const saved = gl.bufferData
      const uploads = []
      gl.bufferData = function (target, data, ...options) {
        if (target === gl.ELEMENT_ARRAY_BUFFER) uploads.push(data.byteLength ?? data)
        return saved.call(this, target, data, ...options)
      }
      const move = async distance => {
        other.z = hero.z + distance
        const tick = g.tick
        while (g.tick < tick + 2) await draw()
      }
      try {
        for (let i = 0; i < 16; i++) await move(i % 2 ? 7.9 : 8.1)
        const jitter = uploads.splice(0)
        await move(8.7)
        const leaving = uploads.splice(0)
        await move(8.1)
        const holding = uploads.splice(0)
        await move(7.9)
        return { jitter, leaving, holding, returning: uploads }
      } finally {
        delete gl.bufferData
      }
    })
    if (report.jitter.length || report.holding.length || report.leaving.length !== 3 ||
        report.leaving.join() !== report.returning.join()) throw Error(JSON.stringify(report))
    return report
  } finally {
    await page.reload()
  }
}
