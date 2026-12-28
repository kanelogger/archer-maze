// ego-browser nodejs helper. Start with a fresh local build on its title screen.
// Do not use recorded mouse-up counts as a count of successful in-game shots.
export async function benchmark(page) {
  const url = new URL(await page.url())
  const offline = url.protocol === 'file:' && !url.hostname && url.pathname.endsWith('/ArcherMaze.html')
  const local = url.protocol === 'http:' && ['127.0.0.1','localhost'].includes(url.hostname)
  if (!local && !offline) throw Error('Expected a local preview or the standalone demo')
  const home = await page.snapshot()
  if (!home.includes('迷宫弓箭手') || !home.includes('开始游戏')) throw Error('Expected the title screen')
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const click = async (name) => {
    const snap = await page.snapshot()
    const row = snap.split('\n').find((r) => r.includes('button[name="' + name + '"]'))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw new Error(snap)
    await page.click(ref)
  }
  await page.evaluate(() => {
    const tracker = (window.perfRun = {
      loadedAt: 0,
      cold: 0,
      dt: [],
      samples: [],
      draw: 0,
      peak: 0,
      beforeReady: 0,
      tailPeak: 0,
      last: 0,
      t: 0,
      start: 0,
      errors: [],
      moves: 0,
      shots: 0,
      live: [],
      long: [],
      visible: [],
    })
    addEventListener('error', (e) => tracker.errors.push(e.message))
    addEventListener('unhandledrejection', (e) => tracker.errors.push(String(e.reason)))
    addEventListener('visibilitychange', () =>
      tracker.visible.push([performance.now(), document.visibilityState]),
    )
    for (const type of ['longtask', 'long-animation-frame']) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue
      tracker.live.push(type)
      const observer = new PerformanceObserver((entries) => {
        for (const e of entries.getEntries()) {
          tracker.long.push({
            type: e.entryType,
            at: e.startTime,
            duration: e.duration,
            blocking: e.blockingDuration,
            remaining: e.renderStart ? e.startTime + e.duration - e.renderStart : undefined,
            js: e.scripts?.map((v) => [v.invoker, v.duration]),
          })
        }
      })
      observer.observe({ type })
    }
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
      const proto = WebGL2RenderingContext.prototype
      const method = proto[name]
      proto[name] = function (...a) {
        tracker.draw++
        return method.apply(this, a)
      }
    }
    window.addEventListener(
      'click',
      (e) => {
        if (e.target.closest('[data-action=pick-role]')) tracker.loadedAt = performance.now()
      },
      true,
    )
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) tracker.shots++
    })
    window.addEventListener('keydown', () => tracker.moves++)
    const snapshot = () => {
      const clock = document.querySelector('.clock b')?.textContent
      const memory = performance.memory?.usedJSHeapSize
      const score = document.querySelector('.level')?.innerText
      return { elapsed: Math.round(tracker.t / 1000), clock, score, memory, draw: tracker.draw }
    }
    function sample(stamp) {
      const r = tracker
      if (!document.querySelector('#loading').hidden) {
        r.beforeReady = Math.max(r.beforeReady, r.draw)
        r.draw = 0
      }
      if (r.draw && document.querySelector('.clock b') && !document.querySelector('#panel[open]')) {
        if (!r.start) {
          r.start = stamp
          r.cold = stamp - r.loadedAt
        }
        if (r.last) r.dt.push(stamp - r.last)
        r.t = stamp - r.start
        r.last = stamp
        if (r.t >= r.samples.length * 15000) r.samples.push(snapshot())
        r.peak = Math.max(r.peak, r.draw)
        if (r.t > 2000) r.tailPeak = Math.max(r.tailPeak, r.draw)
        r.draw = 0
      }
      if (document.querySelector('tbody tr')) return
      requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
  })
  const pickRole = async (role = 'archer') => {
    await page.waitForFunction(
      (r) => !!document.querySelector(`#role-select[open] [data-action="pick-role"][data-role="${r}"]`),
      role,
      { timeout: 5000 },
    )
    const label = role === 'assassin' ? '刺客' : '弓箭手'
    const pattern = new RegExp(`button\\[name="[^"]*${label}`)
    const snap = await page.snapshot()
    const row = snap.split('\n').find((r) => pattern.test(r))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw new Error(snap)
    await page.click(ref)
  }
  await click('开始游戏')
  await pickRole('archer')
  await page.waitForFunction(() => window.perfRun.dt.length > 10, undefined, { timeout: 8000 })

  let left = false
  const until = Date.now() + 322000
  let i = 0
  const directions = ['w', 'w', 'd', 'w', 'w', 'a', 'w', 's', 'a', 'd', 'w', 'w']
  let dir = ''
  while (Date.now() < until) {
    const s = await page.evaluate(() => [
      window.perfRun.t,
      !!document.querySelector('tbody tr'),
      !!document.querySelector('#panel[open]'),
    ])
    if (s[1] || s[2]) break

    const intended = directions[Math.floor(i / 3) % directions.length]
    if (i % 60 === 30) await page.keyboard.down('m')
    if (i % 60 === 33) await page.keyboard.up('m')
    if (dir !== intended || i % 5 === 0) {
      if (dir) await page.keyboard.up(dir)
      dir = intended
      await page.keyboard.down(dir)
    }
    const x = 940 + Math.round(Math.sin(i * 0.18) * 360),
      y = 511 + Math.round(Math.sin(i * 0.071) * 34)
    await page.mouse.move(x, y, { label: '转向沿迷宫移动', steps: 3 })
    await page.mouse.down({ button: 'right', label: '右键试瞄' })
    await page.mouse.move(x + Math.round(190 * Math.cos(i * 0.27)), y + Math.round(6 * Math.sin(i * 0.283)), {
      label: '转向追踪目标',
      steps: 5,
    })
    await page.mouse.up({ button: 'right', label: '停下转动' })
    if (i % 4 === 0) {
      await page.mouse.down({ button: 'left', label: '测试连续蓄力' })
      left = true
    }
    if (i % 4 === 2 && left) {
      await page.mouse.up({ button: 'left', label: '松弦发射' })
      left = false
    }
    await page.waitForFunction(
      (t) => window.perfRun.t > t + 477 || document.querySelector('#panel[open]'),
      s[0],
      { timeout: 4000 },
    )
    i++
  }
  if (dir) await page.keyboard.up(dir)
  await page.keyboard.up('m')
  if (left) await page.mouse.up({ button: 'left', label: '完成射击测试' })

  const report = await page.evaluate(() => {
    const p = window.perfRun
    const n = p.dt.length,
      sorted = p.dt.slice().sort((a, b) => a - b)
    return {
      performanceObservers: p.live,
      slowTasks: p.long.map((e) => ({ ...e, at: e.at - p.start })),
      visibilityChanges: p.visible.map(([at, visibility]) => [at - p.start, visibility]),
      build: document.scripts[0].src.split('/').pop() || location.pathname.split('/').pop(),
      externalRequests: performance.getEntriesByType('resource').filter(e=>/^https?:/.test(e.name) && e.name.indexOf(location.origin+'/') !== 0).length,
      resolution: [document.querySelector('#world').width, document.querySelector('#world').height],
      frames: n,
      ms: p.t,
      coldMs: p.cold,
      slowFrames: p.dt.reduce(
        (a, d, i) => {
          if (d > 33.4) a.slow.push({ frame: i, at: a.time, ms: d })
          a.time += d
          return a
        },
        { slow: [], time: 0 },
      ).slow,
      fps: (n * 1000) / p.t,
      p95: sorted[Math.floor(n * 0.95)],
      p99: sorted[Math.floor(n * 0.99)],
      max: sorted.at(-1),
      over33: p.dt.filter((a) => a > 33.4).length,
      warmDraws: p.beforeReady,
      peakDraws: p.peak,
      after2sPeak: p.tailPeak,
      samples: p.samples,
      shots: p.shots,
      keys: p.moves,
      errors: p.errors,
      results: document.querySelector('tbody')?.innerText,
    }
  })

  if (!report.results) throw Error('Match interrupted. Timing was not a full game.')
  return report
}
