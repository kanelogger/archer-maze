// Run on the development server in a dedicated ego-lite tab.
// Alter rank only. Read the painted marker pixels back from the actual HUD.
export async function leaderMap(page, capture) {
  const link = new URL(await page.url())
  if (!['127.0.0.1', 'localhost'].includes(link.hostname)) throw Error('Expected local dev page')
  link.search = '?seed=3172742380'
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await page.goto(link.href)
  const row = (await page.snapshot()).split('\n').find((s) => s.includes('button[name="开始游戏"]'))
  const ref = row?.match(/@\d+/)?.[0]
  if (!ref) throw Error('Expected title screen')
  await page.click(ref)
  await page.waitForFunction(
    () => !!document.querySelector('#role-select[open] [data-action="pick-role"][data-role="archer"]'),
    undefined,
    { timeout: 5000 },
  )
  {
    const roleRow = (await page.snapshot()).split('\n').find((s) => /button\[name="[^"]*弓箭手/.test(s))
    const roleRef = roleRow?.match(/@\d+/)?.[0]
    if (!roleRef) throw Error('Missing role button archer')
    await page.click(roleRef)
  }
  await page.waitForFunction(() => window.__debug?.stats().time > 0.7)
  const ids = await page.evaluate(() => {
    const g = window.__debug.game
    const [p] = g.actors
    g.bots.update = () => new Map()
    const remote = g.actors.filter((a) => a.hp && Math.hypot(p.x - a.x, p.z - a.z) > 26)
    const first = remote[0]
    const second = remote.find((a) => Math.hypot(first.x - a.x, first.z - a.z) > 14)
    if (!first || !second) throw Error('Missing two distant archers')
    return [first.id, second.id, p.id]
  })
  const results = []
  for (const [index, id] of ids.entries()) {
    const start = await page.evaluate(
      ({ id, xp }) => {
        const g = window.__debug.game
        g.actors[id].xp = xp
        return g.tick
      },
      { id, xp: 15 + index },
    )
    await page.waitForFunction((t) => window.__debug.game.tick > t + 2, start)
    for (const zoom of [false, true]) {
      if (zoom) await page.keyboard.down('m')
      try {
        await page.waitForFunction(
          (expected) => document.querySelector('.intel').classList.contains('expanded') === expected,
          zoom,
        )
        const state = await page.evaluate(() => {
          const g = window.__debug.game,
            p = g.actors[0],
            a = g.rankings()[0]
          const map = document.querySelector('.radar canvas'),
            w = map.width,
            h = map.height
          const pixels = map.getContext('2d').getImageData(0, 0, w, h).data
          const badge = [],
            arrow = []
          for (let i = 0; i < pixels.length; i += 4) {
            const r = pixels[i],
              g = pixels[i + 1],
              b = pixels[i + 2]
            const list =
              r === 255 && g === 206 && b === 56 ? badge : r === 48 && g === 246 && b === 255 ? arrow : null
            if (list)
              list.push([((((i / 4) % w) + 0.5) * 85.5) / w, (1 - (Math.floor(i / 4 / w) + 0.5) / h) * 85.5])
          }
          const center = (points) =>
            points.length ? [0, 1].map((k) => points.reduce((sum, v) => sum + v[k], 0) / points.length) : null
          const crown = center(badge),
            self = center(arrow)
          const { camera, fov, closeMix } = window.__debug.stats()
          const depth = (p.x - camera[0]) * Math.sin(p.yaw) + (p.z - camera[2]) * Math.cos(p.yaw)
          const y = Math.atan2(camera[1] - p.height / 2, depth) + p.pitch
          const ratio = 0.5 + (0.5 * Math.tan(y)) / Math.tan(fov / 2)
          return {
            id: a.id,
            legend: document.querySelector('.map-key em').textContent,
            expected: a.id ? '榜首 · ' + a.name : '你的位置已公开',
            range: Math.hypot(a.x - p.x, a.z - p.z),
            leader: [a.x, a.z],
            crown,
            player: [p.x, p.z],
            self,
            crownError: crown ? Math.hypot(a.x - crown[0], a.z - crown[1]) : null,
            arrowError: self ? Math.hypot(p.x - self[0], p.z - self[1]) : null,
            ratio,
            closeMix,
          }
        })
        const { crownError, arrowError, legend, expected, ratio, closeMix } = state
        if (
          state.id !== id ||
          legend !== expected ||
          crownError === null ||
          arrowError === null ||
          arrowError > 1.4 ||
          (id ? crownError > 1.4 : crownError < 5 || crownError > 19) ||
          closeMix !== 0 ||
          Math.abs(ratio - 0.65) > 0.001
        )
          throw Error(JSON.stringify(state))
        results.push({ zoom, ...state })
        if (capture) await capture(index, zoom)
      } finally {
        if (zoom) await page.keyboard.up('m')
      }
    }
  }
  await page.keyboard.press('Escape')
  return results
}
