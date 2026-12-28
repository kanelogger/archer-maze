// Dedicated ego-lite tab at the local dev title. Rebuild the two crossing
// cases measured by scarf-pass.mjs. The recorded WebM contains only the
// WebGL canvas. DOM label positions are sampled and returned separately.
export async function traverse(page, onTarget = true) {
  const url = new URL(await page.url())
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw Error('Expected local dev page')
  url.search = '?seed=3172742380'
  await page.goto(url.href)
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await page.evaluate(() => {
    window.issues = []
    window.addEventListener('error', (e) => issues.push(e.message))
    window.addEventListener('unhandledrejection', (e) => issues.push(String(e.reason)))
  })
  const click = async (name) => {
    const snap = await page.snapshot()
    const row = snap.split('\n').find((r) => r.includes('button[name="' + name + '"]'))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw new Error(snap)
    await page.click(ref)
  }

  await click('开始游戏')
  await page.waitForFunction(
    () => !!document.querySelector('#role-select[open] [data-action="pick-role"][data-role="archer"]'),
    undefined,
    { timeout: 5000 },
  )
  {
    const snap = await page.snapshot()
    const row = snap.split('\n').find((r) => /button\[name="[^"]*弓箭手/.test(r))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw new Error(snap)
    await page.click(ref)
  }
  await page.waitForFunction(() => __debug.stats().time > 1.0, undefined, { timeout: 8000 })

  await page.keyboard.press('Escape')
  await page.waitForFunction(() => __debug.stats().state === 'paused')
  const kickoff = await page.evaluate((onTarget) => {
    const g = __debug.game,
      [p, a, b] = g.actors,
      i = g.maze.plazas[0],
      x = ((i % 19) + 0.5) * 4.5,
      z = (Math.floor(i / 19) + 0.5) * 4.5
    // Cross at normal running speed, return, then repeat at a third of
    // that speed so several frames capture the closest pass of the tail.
    const runs = [[4, 54, 1], [72, 122, -1], [143, 293, 1], [309, 459, -1]]
    g.bots.update = () => {
      for (const other of g.actors.slice(3)) other.respawn = 0.68
      if (!window.beginCross) return new Map()
      const n = g.tick - beginCross
      const move = runs.find(([start, end]) => n >= start && n < end)?.[2]
      a.speed = n < 132 ? 6.12 : 2.04
      if (!move) return new Map()
      return new Map([
        [1, { move: { x: move, z: 0 }, yaw: move * 1.57, pitch: 0, draw: false, release: false }],
      ])
    }
    g.crystals.length = g.orbs.length = 0
    for (const actor of g.actors.slice(3)) {
      actor.hp = 0
      actor.respawn = 0.68
    }
    Object.assign(p, { x, z, yaw: 0, pitch: -0.085, hp: 5, armor: 0, invulnerable: 0, charge: 0 })
    Object.assign(a, {
      x: x + 0.86 - 2.55,
      z: z - 2.4,
      yaw: Math.PI * 0.5,
      pitch: 0,
      hp: 5,
      armor: 0,
      invulnerable: 0,
      level: 6,
      scale: 1.5,
      radius: 0.63,
      height: 2.76,
      xp: 110,
    })
    Object.assign(b, {
      x: x + (onTarget ? 0.86 : 3.6),
      z: z + 4.5,
      yaw: Math.PI,
      pitch: 0,
      hp: 5,
      armor: 0,
      invulnerable: 0,
      scale: 1.0,
      radius: 0.42,
      height: 1.84,
      xp: 15,
      level: 1,
    })
    return g.tick
  }, onTarget)
  await click('继续游戏')
  await page.waitForFunction((t) => __debug.game.tick > t + 41, kickoff)
  await page.evaluate(() => {
    const canvas = document.querySelector('#world')
    const stream = canvas.captureStream(60),
      data = []
    const recorder = new MediaRecorder(stream, {
      mimeType: 'video/webm;codecs=vp8',
      videoBitsPerSecond: 12000000,
    })
    window.videoProbe = recorder
    recorder.ondataavailable = (e) => data.push(e.data)
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop())
      const file = new FileReader()
      file.onload = () => {
        window.film = file.result.split(',')[1]
      }
      file.readAsDataURL(new Blob(data, { type: 'video/webm' }))
    }
    recorder.start()
  })

  await page.mouse.down({ button: 'left', label: '保持弓弦张力' })
  try {
    await page.evaluate(() => {
      window.beginCross = __debug.game.tick = 106
      window.tags = { active: [], checks: 0, seen: 0, transitions: [], errors: [] }
      const check = () => {
        const g = __debug.game,
          n = g.tick - beginCross
        const plate = document.querySelector('.enemy.through:not([hidden])')
        const live = Boolean(plate)
        const last = tags.transitions.at(-1)
        if (!last || last.on !== live)
          tags.transitions.push({ tick: n, on: live, offset: g.actors[1].x - g.actors[2].x })
        if (live) {
          const rect = plate.getBoundingClientRect()
          const text = plate.querySelector('b').textContent
          const cross = document.querySelector('.crosshair')
          const hit = cross.classList.contains('confirmed') || cross.classList.contains('kill')
          const ring = (cross.querySelector('svg').getBoundingClientRect().width * (hit ? 39 : 25.25)) / 60
          const em = plate.querySelector('em')
          const box = em.getBoundingClientRect(),
            css = getComputedStyle(em)
          const mat = new DOMMatrixReadOnly(css.transform)
          const reach =
            parseFloat(css.height) / 2 + parseFloat(getComputedStyle(em, '::after').borderTopWidth)
          const gap =
            Math.hypot(
              (box.left + box.right - innerWidth) / 2 + mat.c * reach,
              (box.top + box.bottom - innerHeight) / 2 + mat.d * reach,
            ) - ring
          const point = [n, rect.left, rect.top, Math.round(gap * 100) / 100, text, hit]
          if (text !== g.actors[2].name || gap < 4) tags.errors.push(point)
          if (n !== tags.active.at(-1)?.[0]) tags.active.push(point)
          tags.seen++
        }
        tags.checks++
        if (n < 476) requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    })
    await page.waitForFunction(() => __debug.game.tick - beginCross >= 378, undefined, { timeout: 10000 })
  } finally {
    await page.mouse.up({ button: 'left', label: '向远处目标射击' })
  }
  await page.waitForFunction(() => __debug.game.tick - beginCross >= 477, undefined, { timeout: 3500 })
  const state = await page.evaluate(() => ({
    hp: __debug.game.actors.slice(0, 3).map((a) => a.hp),
    hits: __debug.game.history.hits,
    errors: window.issues,
  }))
  await page.evaluate(() => window.videoProbe.stop())
  await page.waitForFunction(() => !!window.film, undefined, { timeout: 5000 })
  const len = await page.evaluate(() => window.film.length)

  let rec = ''
  for (let i = 0; i < len; i += 1572864) {
    rec += await page.evaluate((i) => window.film.slice(i, i + 1572864), i)
  }

  const trace = await page.evaluate(() => {
    delete window.film
    delete window.videoProbe
    return window.tags
  })
  await page.keyboard.press('Escape')
  if (
    state.errors.length ||
    trace.errors.length ||
    !!trace.seen !== onTarget ||
    state.hp.join(',') !== (onTarget ? '5,5,4' : '5,5,5')
  )
    throw Error(JSON.stringify({ state, errors: trace.errors.slice(0, 4) }))
  return { state, trace, video: Buffer.from(rec, 'base64') }
}
