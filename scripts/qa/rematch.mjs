// Run in ego-lite on the local development server. Like startup.mjs, this uses the
// development-only inspection surface. Fast forward only between measurements.
export async function rematch(page, origin = 'http://127.0.0.1:5189/') {
  await page.goto(origin + '?seed=3172742380')
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  console.log((await page.snapshot()).slice(0, 180))
  await page.evaluate(() => {
    window.issues = []
    window.addEventListener('error', (e) => issues.push(e.message))
    window.addEventListener('unhandledrejection', (e) => issues.push(String(e.reason)))
    const log = console.error
    console.error = (...ar) => {
      issues.push(ar.join(' '))
      log(...ar)
    }
  })
  await page.evaluate(() => {
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (...args) {
      const ret = connect.apply(this, args)
      if (args[0] === this.context.destination && !window.meter) {
        window.meter = this.context.createAnalyser()
        window.meter.fftSize = 8192
        connect.call(this, window.meter)
        AudioNode.prototype.connect = connect
      }
      return ret
    }
    window.measure = () => {
      if (!window.meter) return null
      const samples = new Float32Array(window.meter.fftSize)
      window.meter.getFloatTimeDomainData(samples)
      return { audio: window.meter.context.state, peak: Math.max(...samples.map(Math.abs)) }
    }
  })
  await page.waitForFunction(() => __debug.stats().preflight === 'ready')
  await page.evaluate(() => {
    const clock = (window.clock = [])
    const tex = (window.tex = { calls: 0 })
    const old = WebGL2RenderingContext.prototype.texImage2D
    WebGL2RenderingContext.prototype.texImage2D = function (...args) {
      if (args.some((a) => a instanceof HTMLImageElement)) tex.calls++
      return old.apply(this, args)
    }
    document.addEventListener(
      'click',
      (e) => {
        if (!e.target.closest('button[data-action=pick-role]')) return
        const s = { begin: performance.now(), texBefore: tex.calls }
        clock.push(s)
        function check() {
          const d = __debug.stats()
          if (!d.ready || d.state !== 'playing') return requestAnimationFrame(check)
          s.first = performance.now() - s.begin
          s.uploads = tex.calls - s.texBefore
          s.firstTick = __debug.game.tick
        }
        requestAnimationFrame(check)
      },
      true,
    )
    addEventListener('click', (e) => {
      if (e.target.closest('button[data-action=pick-role]'))
        clock.at(-1).click = performance.now() - clock.at(-1).begin
    })
  })
  const click = async (name) => {
    const snap = await page.snapshot()
    const row = snap.split('\n').find((r) => r.includes('button[name="' + name + '"]'))
    const ref = row?.match(/@\d+/)?.[0]
    if (!ref) throw new Error(snap)
    await page.click(ref)
  }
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
  const runs = []
  for (let i = 0; i < 4; i++) {
    await click(i ? '再来一局' : '开始游戏')
    await pickRole('archer')
    await page.waitForFunction(() => window.__debug.stats().time > 0.5)
    await page.keyboard.down('w')
    try {
      await page.waitForFunction(() => window.__debug.stats().time > 1.28)
    } finally {
      await page.keyboard.up('w')
    }
    await page.mouse.click(570, 390, { button: 'left', label: '试射近距离箭矢' })
    await page.waitForFunction(() => window.__debug.game.history.shots > 0, undefined, { timeout: 1200 })
    runs.push(
      await page.evaluate(() => {
        const st = window.__debug.stats(),
          a = __debug.game.actors[0]
        return {
          timing: window.clock.at(-1),
          resources: [st.meshes, st.materials, st.textures, st.observers, st.scenes],
          seed: st.seed,
          draws: st.drawCalls,
          clock: st.time,
          quickShot: __debug.game.history.shots === 1,
          xp: a.xp,
          sound: window.measure(),
          errors: window.issues.slice(-1),
        }
      }),
    )
    const run = runs[i]
    if (
      run.errors.length ||
      run.timing.firstTick !== 0 ||
      !run.quickShot ||
      run.xp <= 10 ||
      run.resources[4] !== 1 ||
      run.resources.some((count, j) => count !== runs[0].resources[j]) ||
      run.seed !== runs[0].seed
    )
      throw Error(JSON.stringify(run))
    if (i === 3) break
    await page.evaluate(() => {
      const g = window.__debug.game
      while (g.tick < 17975) g.step()
    })
    await page.waitForFunction(() => window.__debug.stats().state === 'results', undefined, { timeout: 4000 })
    console.log(
      'end',
      i,
      await page.evaluate(() => [
        window.__debug.stats().time,
        document.querySelectorAll('tbody tr').length,
        document.querySelector('h2')?.innerText,
      ]),
    )
  }

  await page.keyboard.press('Escape')
  return runs
}
