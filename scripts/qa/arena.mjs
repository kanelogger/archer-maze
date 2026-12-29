import { pickRole } from './pick-role.mjs'

// For ego-lite only. Call with a dedicated tab on the local dev title page.
// The crowd scenario intentionally changes the test match; never use on a player's tab.
async function begin(page) {
  const url = new URL(await page.url())
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    !(await page.evaluate(() => window.__debug?.stats().state === 'home'))
  )
    throw Error('Expected a fresh local development game')
  url.searchParams.set('seed', '3172742380')
  await page.goto(url.href)
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await page.evaluate(() => {
    window.issues = []
    window.addEventListener('error', (e) => window.issues.push(e.message))
    window.addEventListener('unhandledrejection', (e) => window.issues.push(String(e.reason)))
  })
  const click = async (name) => {
    const snap = await page.snapshot()
    const row = snap.split('\n').find((r) => r.includes('button[name="' + name + '"]'))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw new Error(snap)
    await page.click(ref)
  }
  await click('开始游戏')
  await pickRole(page)
  await page.waitForFunction(() => __debug.stats().time > 1, undefined, { timeout: 8000 })
}

export async function mapLayout(page) {
  await begin(page)
  const readMap = () =>
    page.evaluate(async () => {
      const c = document.querySelector('.radar canvas')
      const panel = document.querySelector('.intel')
      const rect = panel.getBoundingClientRect()
      // Offset badges deliberately overlap nearby cells. Read the real
      // terrain pass before the marker layer, then restore the renderer.
      const path = '/src/ui/MinimapRenderer.ts'
      const url = performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname === path).at(-1)
      const { MinimapRenderer } = await import(url?.name ?? path)
      const proto = MinimapRenderer.prototype
      const markers = proto.markers
      const pixels = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          proto.markers = markers
          reject(Error('Missing terrain frame'))
        }, 2000)
        proto.markers = function (...args) {
          clearTimeout(timer)
          proto.markers = markers
          resolve(c.getContext('2d').getImageData(0, 0, c.width, c.height).data)
          return markers.apply(this, args)
        }
      })
      const g = __debug.game, p = g.actors[0], a = g.rankings()[0]
      let verified = 0
      const bad = []
      for (let i = 0; i < 361; i++) {
        const x = i % 19,
          z = Math.floor(i / 19),
          pos =
            (Math.floor(((18.5 - z) * c.height) / 19) * c.width + Math.floor(((x + 0.5) * c.width) / 19)) * 4
        const wall = pixels[pos] === 10 && pixels[pos + 1] === 20 && pixels[pos + 2] === 35
        if (wall !== !!g.maze.walls[i]) bad.push(i)
        else verified++
      }
      return {
        checked: verified,
        skipped: 0,
        bad,
        leader: a.name,
        legend: panel.querySelector('em').innerText,
        me: [p.x, p.z],
        w: innerWidth,
        h: innerHeight,
        gap: rect.left - document.querySelector('.score').getBoundingClientRect().right,
        inside: rect.left > 0 && rect.top > 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
        mapWidth: rect.width,
        overflow: panel.scrollWidth > panel.clientWidth,
        issues: window.issues,
      }
    })
  const views = []
  for (const [width, height] of [
    [1920, 1080],
    [1366, 768],
    [1024, 576],
    [800, 480],
  ]) {
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await page.waitForFunction((w) => innerWidth === w, width)
    views.push(await readMap())
    await page.keyboard.down('m')
    await page.waitForFunction(() => document.querySelector('.intel.expanded'))
    views.push(await readMap())

    await page.keyboard.up('m')
    await page.waitForFunction(() => !document.querySelector('.intel.expanded'))
  }

  await page.keyboard.press('Escape')
  if (views.some((row) => row.gap < 0 || !row.inside || row.overflow || row.bad.length || row.issues.length))
    throw Error(JSON.stringify(views))
  return views
}

export async function crowd(page, { traceGL = false } = {}) {
  await begin(page)
  // Keep CPU timings only for frames over budget. A long display
  // interval alone cannot distinguish simulation, WebGL and scheduling.
  await page.evaluate(async (traceGL) => {
    const path = '/src/scene/MatchSession.ts'
    const module = performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname === path).at(-1)
    const { MatchSession } = await import(module?.name ?? path)
    const proto = MatchSession.prototype
    const frame = proto.frame
    const slow = window.slowCpu = []
    proto.frame = function (dt) {
      proto.frame = frame
      const stages = [[this.game, 'step'], [this.world, 'render'], [this.scene, 'render'], [this.hud, 'render']]
      const totals = new Float64Array(stages.length)
      const undo = stages.map(([object, name], index) => {
        const original = object[name]
        const own = Object.hasOwn(object, name)
        object[name] = function (...args) {
          const start = performance.now()
          const value = original.apply(this, args)
          totals[index] += performance.now() - start
          return value
        }
        return () => { if (own) object[name] = original; else delete object[name] }
      })
      // Optional per-command wall time, not GPU execution time. Avoid
      // readPixels, gl.finish and state queries that can create a stall.
      const commands = []
      if (traceGL) {
        const gl = this.scene.getEngine().getRenderingCanvas().getContext('webgl2')
        for (const name of ['drawElements', 'drawElementsInstanced', 'drawArrays', 'drawArraysInstanced',
          'bufferSubData', 'bufferData', 'texImage2D', 'texSubImage2D', 'useProgram', 'linkProgram',
          'compileShader', 'getProgramParameter', 'getShaderParameter', 'getParameter', 'blitFramebuffer']) {
          const original = gl[name]
          const own = Object.hasOwn(gl, name)
          gl[name] = function (...args) {
            const start = performance.now()
            const result = original.apply(this, args)
            const ms = performance.now() - start
            if (ms >= 2) commands.push({ name, ms, count: name.startsWith('drawElements') ? args[1] : undefined })
            return result
          }
          undo.push(() => { if (own) gl[name] = original; else delete gl[name] })
        }
      }
      this.frame = function (delta) {
        commands.length = 0
        totals.fill(0)
        const start = performance.now()
        frame.call(this, delta)
        const ms = performance.now() - start
        if (ms > 16.7) {
          const [simulation, pose, render, hud] = totals
          slow.push({
            tick: this.game.tick, ms, simulation, pose, render, hud,
            rest: ms - simulation - pose - render - hud,
            commands: traceGL ? commands.slice() : undefined,
          })
        }
      }
      window.restoreCrowd = () => { delete this.frame; undo.forEach(f => f()) }
      this.frame(dt)
    }
  }, traceGL)
  const place = () =>
    page.evaluate(() => {
      const g = __debug.game,
        i = g.maze.plazas[0],
        x = ((i % 19) + 0.5) * 4.5,
        z = (Math.floor(i / 19) + 0.5) * 4.5,
        a = g.actors[0]
      const yaw = a.yaw
      for (let k = 0; k < 8; k++) {
        const b = g.actors[k],
          rad = yaw + (k - 4) * 0.367
        const score = b.id ? 55 : 110,
          scale = b.id ? 1.3 : 1.5
        Object.assign(b, {
          x: k ? x + 5 * Math.sin(rad) : x - 2 * Math.sin(yaw),
          z: k ? z + 5 * Math.cos(rad) : z - 2 * Math.cos(yaw),
          hp: 5,
          respawn: 0,
          invulnerable: 0,
          level: k ? 4 : 6,
          xp: score,
          scale,
          height: 1.84 * scale,
          speed: k ? 6.55 : 6.12,
          radius: 0.42 * scale,
          armor: 3,
          armorTime: 10,
          speedTime: 10,
          claw: true,
        })
      }
    })
  await place()
  await page.mouse.move(960, 540, { label: '面向广场对手' })
  await page.mouse.down({ button: 'left', label: '六级满蓄测试' })
  await page
    .waitForFunction(() => document.querySelector('.crosshair.full') !== null, undefined, { timeout: 1800 })
    .catch(() => {})

  await page.mouse.up({ button: 'left', label: '射击对手' })
  await page.evaluate(() => {
    window.record = {
      last: 0,
      start: performance.now(),
      trace: [],
      active: true,
      draw: 0,
      heap: [],
      slow: [],
      tasks: [],
      observers: [],
      visibility: [],
    }
    const r = window.record
    r.change = () => r.visibility.push([performance.now() - r.start, document.visibilityState])
    document.addEventListener('visibilitychange', r.change)
    for (const type of ['longtask', 'long-animation-frame']) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue
      const observer = new PerformanceObserver((batch) => {
        for (const event of batch.getEntries()) {
          r.tasks.push({
            type,
            at: event.startTime - r.start,
            duration: event.duration,
            js: event.scripts?.map((s) => [s.invoker, s.duration]),
          })
        }
      })
      observer.observe({ type })
      r.observers.push(observer)
    }
    function sample(stamp) {
      if (!r.active) return
      if (r.last) {
        const dt = stamp - r.last
        r.trace.push(dt)
        if (dt > 33.4)
          r.slow.push({
            at: r.last - r.start,
            dt,
            frame: r.trace.length,
            tick: __debug.game.tick,
            heap: performance.memory?.usedJSHeapSize,
            visibility: document.visibilityState,
          })
      }
      if (r.trace.length % 12 === 0) r.draw = Math.max(r.draw, window.__debug.stats().drawCalls)
      if (r.trace.length % 120 === 0) r.heap.push(performance.memory?.usedJSHeapSize)
      r.last = stamp
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  for (let round = 0; round < 8; round++) {
    await place()
    const offset = await page.evaluate(() => __debug.game.time)
    await page.mouse.move(645, 510, { label: '检查多人近景' })
    await page.mouse.down({ button: 'right', label: '控制转身角度' })
    for (let i = 0; i < 10; i++) {
      if (i % 3 === 0) await page.mouse.down({ button: 'left', label: '射击蓄力测试' })
      await page.mouse.move(
        645 + Math.round(Math.sin(i * 0.8) * 208),
        515 + Math.round(26 * Math.sin(i * 0.6)),
        { label: '在多人中瞄准', steps: 2 },
      )
      if (i % 3 === 2 || i === 9) await page.mouse.up({ button: 'left', label: '释放强力箭矢' })
      await page.waitForFunction((t) => __debug.game.time >= t, offset + (i + 1) * 0.39)
    }
    await page.mouse.up({ button: 'right', label: '结束混战回合' })
  }

  const report = await page.evaluate(() => {
    const r = window.record
    r.active = false
    window.restoreCrowd()
    r.observers.forEach((o) => o.disconnect())
    document.removeEventListener('visibilitychange', r.change)
    const frames = r.trace.length
    const elapsed = r.trace.reduce((x, y) => x + y, 0)
    const s = r.trace.sort((a, b) => a - b)
    return {
      frames,
      elapsed,
      fps: (1000 * frames) / elapsed,
      p95: s[Math.floor(frames * 0.95)],
      p99: s[Math.floor(frames * 0.99)],
      max: s.at(-1),
      draw: r.draw,
      slowFrames: r.slow,
      slowCpu: window.slowCpu,
      longTasks: r.tasks,
      visibilityChanges: r.visibility,
      heapSamples: r.heap,
      errors: window.issues.length,
    }
  })
  await page.keyboard.press('Escape')
  return report
}
