// Navigation check on the real single-file build. No module imports,
// game telemetry, visibility bypasses, fixed seeds or script-injected input.
// Infer terrain, facing and the three public plaza positions from the HUD.
function readRadar() {
  const canvas = document.querySelector('.radar canvas')
  const rect = canvas.getBoundingClientRect()
  const size = canvas.width,
    tile = size / 19
  const rgba = canvas.getContext('2d').getImageData(0, 0, size, size).data
  const swatches = [0xff8870, 0x58e4ab, 0xc4a5ff]
  const arrow = [],
    badges = [[], [], []],
    walls = new Array(361).fill(0)
  for (let i = 0; i < rgba.length; i += 4) {
    const c = rgba[i] * 65536 + rgba[i + 1] * 256 + rgba[i + 2]
    if (c !== 0x0a1423 && c !== 0x30f6ff && !swatches.includes(c)) continue
    const x = (((i / 4) % size) + 0.5) / tile,
      z = 19 - (Math.floor(i / (size * 4)) + 0.5) / tile
    if (c === 0x0a1423) walls[19 * Math.floor(z) + Math.floor(x)]++
    else if (c === 0x30f6ff) arrow.push({ x, z })
    else badges[swatches.indexOf(c)].push({ x, z })
  }
  const sum = (a, fn) => a.reduce((s, v) => s + fn(v), 0)
  const mean = (a, k) => sum(a, (r) => r[k]) / a.length
  const x = mean(arrow, 'x'),
    z = mean(arrow, 'z')
  // The arrow's third central moment points toward its single forward
  // tip. The camera starts in a cardinal direction after every respawn.
  const dx = sum(arrow, (r) => (r.x - x) ** 3),
    dz = sum(arrow, (r) => (r.z - z) ** 3)
  const heading = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 1 : 3) : dz > 0 ? 0 : 2
  const snap = (v) => Math.round((v - 0.5) / 2) * 2
  const places = badges.map((pixels) => {
    if (pixels.length < 9) return null
    const cx = snap(mean(pixels, 'x')),
      cz = snap(mean(pixels, 'z'))
    return cx >= 2 && cx <= 16 && cz >= 2 && cz <= 16 ? 19 * cz + cx : null
  })
  return {
    x,
    z,
    heading,
    count: arrow.length,
    time: performance.now(),
    expanded: !!canvas.closest('.intel.expanded'),
    width: rect.width,
    height: rect.height,
    dead: document.querySelector('.crosshair').hidden,
    xp: document.querySelector('.level span').textContent,
    legend: document.querySelector('.map-key em').textContent,
    walls: walls.map((n) => n > tile * tile * 0.36),
    places,
    // Ordinary coloured rings alone are insufficient evidence of a large
    // map icon. The three glyphs are painted inside a ring of radius 0.68 tiles.
    glyphPixels: places.map((site, i) => {
      if (site === null) return 0
      const cx = (site % 19) + 0.5,
        cz = Math.floor(site / 19) + 0.5
      return badges[i].filter((p) => Math.hypot(p.x - cx, p.z - cz) < 0.55).length
    }),
  }
}
function plan(s, sites) {
  const here = Math.floor(s.z) * 19 + Math.floor(s.x)
  const queue = [here],
    prev = new Map([[here, -1]])
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i]
    if (sites.includes(p)) {
      const steps = []
      for (let j = p; j !== here; j = prev.get(j)) steps.unshift(j)
      let to = steps[0] ?? here
      // Advance through a straight passage, but cut no corners.
      for (const j of steps.slice(1)) {
        if (j - to !== steps[0] - here) break
        to = j
      }
      return { site: p, to, remaining: steps.length }
    }
    for (const q of [p + 19, p + 1, p - 19, p - 1]) {
      if (q < 0 || q >= 361 || s.walls[q] || prev.has(q) || Math.abs((q % 19) - (p % 19)) > 1) continue
      prev.set(q, p)
      queue.push(q)
    }
  }
}
export async function tour(page, capture) {
  const link = new URL(await page.url())
  if (link.protocol !== 'file:' || link.hostname || !link.pathname.endsWith('/ArcherMaze.html'))
    throw Error('Expected packaged demo')
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const line = (await page.snapshot()).split('\n').find((s) => s.includes('button[name="开始游戏"]'))
  const ref = line?.match(/@\d+/)?.[0]
  if (!ref) throw Error('Expected the title')
  await page.click(ref)
  await page.waitForFunction(
    () => !!document.querySelector('#role-select[open] [data-action="pick-role"][data-role="archer"]'),
    undefined,
    { timeout: 5000 },
  )
  {
    const roleLine = (await page.snapshot()).split('\n').find((s) => /button\[name="[^"]*弓箭手/.test(s))
    const roleRef = roleLine?.match(/@\d+/)?.[0]
    if (!roleRef) throw Error('Missing role button archer')
    await page.click(roleRef)
  }
  await page.waitForFunction(
    () => document.querySelector('.clock b') && document.querySelector('#loading').hidden,
  )
  const initial = await page.evaluate(() => ({
    width: document.querySelector('.radar canvas').getBoundingClientRect().width,
    expanded: !!document.querySelector('.intel.expanded'),
  }))
  if (initial.expanded || !(initial.width > 0)) throw Error('Expected the compact radar before pressing M')
  let key = ''
  const hold = async (k) => {
    if (key === k) return
    if (key) await page.keyboard.up(key)
    if (k) await page.keyboard.down(k)
    key = k
  }
  const output = {
    method: 'Standalone map pixels, cardinal WASD without rotation',
    readings: 0,
    map: { compactWidth: initial.width, expandedReads: 0, minWidth: Infinity, maxWidth: 0 },
    spectating: [],
    acrossRespawn: 'not observed',
    released: null,
    visits: [],
    markers: [null, null, null],
    icons: {},
    samples: [],
    noRoute: 0,
  }
  const names = ['sun', 'antlers', 'moon']
  const arrived = new Set()
  const approach = new Set()
  // The maze is static. A moving crown can temporarily obscure most of a
  // solid tile. Keep the evidence of that wall from earlier readings.
  const walls = new Array(361).fill(false)
  let pending,
    spectator,
    started,
    previous,
    nextSample = 0,
    missingSince
  const fail = (reason) => {
    throw Error(
      JSON.stringify({
        reason,
        ms: output.ms,
        markers: output.markers,
        visits: output.visits,
        map: output.map,
        spectating: output.spectating,
        lastSample: output.samples.at(-1),
      }),
    )
  }
  const wait = async (s) =>
    page.waitForFunction(
      ({ time, dead }) =>
        performance.now() - time >= 96 ||
        document.querySelector('.crosshair').hidden !== dead ||
        !document.querySelector('.intel.expanded'),
      { time: s.time, dead: s.dead },
      { timeout: 2500 },
    )
  await page.keyboard.down('m')
  try {
    await page.waitForFunction(() => !!document.querySelector('.intel.expanded'))
    for (;;) {
      const s = await page.evaluate(readRadar)
      started ??= s.time
      const t = Math.round(s.time - started)
      output.ms = t
      output.readings++
      if (!s.expanded || s.width < initial.width * 1.5 || Math.abs(s.height - s.width) > 1)
        fail('M lost its expanded HUD at ' + t + 'ms, width ' + s.width + ', dead=' + s.dead)
      output.map.expandedReads++
      output.map.minWidth = Math.min(output.map.minWidth, s.width)
      output.map.maxWidth = Math.max(output.map.maxWidth, s.width)
      if (!s.count || !Number.isFinite(s.x + s.z)) fail('No player arrow')
      for (let i = 0; i < 361; i++) walls[i] ||= s.walls[i]
      for (const [i, name] of names.entries()) {
        const site = s.places[i]
        if (site === null) continue
        if (output.markers[i] !== null && output.markers[i] !== site) fail('Marker moved: ' + name)
        output.markers[i] = site
        if (s.glyphPixels[i] >= 6) {
          output.icons[name] ??= { site, firstMs: t, pixels: s.glyphPixels[i] }
        }
      }
      const known = output.markers.filter((site) => site !== null)
      if (new Set(known).size !== known.length) fail('Two landmark colours share one tile')
      const sample = {
        ms: t,
        x: +s.x.toFixed(3),
        z: +s.z.toFixed(3),
        heading: s.heading,
        hud: s.legend,
        xp: s.xp,
        dead: s.dead,
        expanded: s.expanded,
        width: s.width,
      }
      const changed = previous && previous.dead !== s.dead
      if (changed || t >= nextSample) output.samples.push(sample)
      if (t >= nextSample) nextSample = t + 1000
      previous = sample
      if (t >= 85000) fail('Timed out before confirming three distinct visits')
      if (output.readings === 1 && capture) await capture('start')
      if (s.dead) {
        await hold('')
        if (!spectator) {
          spectator = { death: sample, reads: 0, respawn: null }
          output.spectating.push(spectator)
          approach.clear()
          pending = undefined
        }
        spectator.reads++
        await wait(s)
        continue
      }
      if (spectator) {
        spectator.respawn = sample
        spectator = undefined
        output.acrossRespawn = 'observed expanded at death, during spectating and after respawn'
      }
      if (arrived.size === names.length) break
      const goals = output.markers.filter((site, i) => site !== null && !arrived.has(names[i]))
      const next = plan({ ...s, walls }, goals)
      if (!next) {
        await hold('')
        output.noRoute++
        missingSince ??= t
        if (t - missingSince > 3000) fail('No route to a remaining landmark')
        await wait(s)
        continue
      }
      missingSince = undefined
      const name = names[output.markers.indexOf(next.site)]
      const distance = Math.hypot((next.site % 19) + 0.5 - s.x, Math.floor(next.site / 19) + 0.5 - s.z)
      // A spawn on a plaza is not a navigated arrival. Leave its centre and
      // return before crediting the visit; all plazas have a 3x3 open floor.
      if (distance >= 0.65) approach.add(name)
      if (!approach.has(name)) next.to = next.site + 1
      if (pending?.name !== name || distance >= 0.38) pending = undefined
      if (approach.has(name) && next.remaining === 0 && distance < 0.38) {
        await hold('')
        if (!pending) {
          pending = { name, ms: t }
          await wait(s)
          continue
        }
        arrived.add(name)
        output.visits.push({ ...sample, name, site: next.site, enteredMs: pending.ms })
        pending = undefined
        if (capture) await capture(name)
        continue
      }
      const dx = (next.to % 19) + 0.5 - s.x,
        dz = Math.floor(next.to / 19) + 0.5 - s.z
      // Centre on the corridor's short axis first. This prevents cutting
      // diagonally through an inside corner when the target tile changes.
      const sideways = (Math.abs(dx) > 0.21 && Math.abs(dz) > Math.abs(dx)) || Math.abs(dz) <= 0.21
      const direction = sideways ? (dx > 0 ? 1 : 3) : dz > 0 ? 0 : 2
      await hold('wdsa'[(direction + 4 - s.heading) % 4])
      await wait(s)
    }
    for (const name of names)
      if (!output.icons[name] || !arrived.has(name)) fail('Missing glyph or visit: ' + name)
    if (output.visits.some((v, i) => v.ms <= v.enteredMs || (i && v.enteredMs <= output.visits[i - 1].ms)))
      fail('Missing distinct arrival times')
  } finally {
    await hold('')
    await page.keyboard.up('m')
    try {
      await page.waitForFunction(
        (width) =>
          !document.querySelector('.intel.expanded') &&
          Math.abs(document.querySelector('.radar canvas').getBoundingClientRect().width - width) <= 1,
        initial.width,
        { timeout: 2000 },
      )
      output.released = await page.evaluate(() => ({
        width: document.querySelector('.radar canvas').getBoundingClientRect().width,
        expanded: !!document.querySelector('.intel.expanded'),
      }))
      if (output.released.expanded || Math.abs(output.released.width - initial.width) > 1)
        fail('Compact radar not restored after releasing M')
    } finally {
      await page.keyboard.press('Escape')
    }
  }
  return output
}
