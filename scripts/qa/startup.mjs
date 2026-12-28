// ego-lite only, dedicated dev title tab. Compare natural immediate clicks,
// completion of menu staging, interruption and a browser without idle callbacks.
// Blocking idle callbacks for the last case changes scheduling only on this tab.
export async function measureStarts(page) {
  const location = new URL(await page.url())
  if (
    !['localhost', '127.0.0.1'].includes(location.hostname) ||
    !(await page.evaluate(() => window.__debug?.stats().state === 'home'))
  )
    throw Error('Expected a local development title page')
  location.searchParams.set('seed', '3172742380')
  const click = async (name) => {
    const line = (await page.snapshot()).split('\n').find((r) => r.includes('button[name="' + name + '"]'))
    const ref = line?.match(/@\d+/)?.[0]
    if (!ref) throw Error('Missing button ' + name)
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
    const line = (await page.snapshot()).split('\n').find((r) => pattern.test(r))
    const ref = line?.match(/@\d+/)?.[0]
    if (!ref) throw Error('Missing role button ' + role)
    await page.click(ref)
  }
  const results = []
  const watch = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
    source: `(()=>{
    if(location.origin!==${JSON.stringify(location.origin)})return
    const trace=window.boot={errors:[],long:[],times:[],hiddenHud:null}
    if(new URLSearchParams(location.search).has('noIdle')){
      Object.defineProperty(window,'requestIdleCallback',{value:undefined,configurable:true})
    }
    addEventListener('error',e=>trace.errors.push(e.message))
    addEventListener('unhandledrejection',e=>trace.errors.push(String(e.reason)))
    if(PerformanceObserver.supportedEntryTypes.includes('longtask')){
      new PerformanceObserver(entries=>{for(const t of entries.getEntries())trace.long.push([t.startTime,t.duration])}).observe({type:'longtask'})
    }
    const observe=()=>{
      const s=window.__debug?.stats()
      if(s?.preflight==='ready'&&!trace.stagedAt)trace.stagedAt=performance.now()
      if(s?.state==='playing'&&s.ready){
        trace.first=performance.now()
        trace.tick=window.__debug.game.tick
        return
      }
      requestAnimationFrame(observe)
    }
    requestAnimationFrame(observe)
    addEventListener('click',e=>{
      if(!e.target.closest('[data-action=pick-role]'))return
      trace.stamp=performance.now()
      trace.before=window.__debug.stats()
      trace.hiddenHud=document.querySelector('#hud').hidden
      trace.hiddenGame=!window.__debug.game
    },true)
    addEventListener('click',e=>{
      if(e.target.closest('[data-action=pick-role]'))trace.handler=performance.now()-trace.stamp
    })
  })()`,
  })
  try {
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    })
    for (const mode of [
      'ready',
      'immediate',
      'immediate',
      'ready',
      'ready',
      'immediate',
      'interrupt',
      'noIdle',
    ]) {
      const url = new URL(location)
      if (mode === 'interrupt' || mode === 'noIdle') url.searchParams.set('noIdle', '1')
      await page.goto(url.href)
      if (mode === 'ready')
        await page.waitForFunction(() => window.__debug?.stats().preflight === 'ready', undefined, {
          timeout: 9000,
        })
      await click('开始游戏')
      await pickRole('archer')
      let stoppedAt = null,
        resumedAt = null
      if (mode === 'interrupt') {
        await page.keyboard.press('Escape')
        await page.waitForFunction(() => window.__debug.stats().state === 'paused')
        stoppedAt = await page.evaluate(() => window.__debug.game.tick)
        await click('继续游戏')
        resumedAt = await page.evaluate(() => window.__debug.game.tick)
      }
      await page.waitForFunction(() => window.boot.first && window.__debug.stats().time > 0.5, undefined, {
        timeout: 10000,
      })
      const measured = await page.evaluate(() => {
        const { stamp, handler, hiddenGame, hiddenHud, before, stagedAt, errors, first, tick, long } =
          window.boot
        const state = window.__debug.stats()
        return {
          stamp,
          handler,
          hiddenGame,
          hiddenHud,
          before,
          stagedAt,
          firstMs: first - stamp,
          tick,
          errors,
          resources: [state.meshes, state.materials, state.textures, state.observers, state.scenes],
          longTasks: long.map(([t, ms]) => [Math.round(t - stamp), ms]),
        }
      })
      const row = { mode, stoppedAt, resumedAt, ...measured }
      results.push(row)
      if (
        !row.hiddenGame ||
        !row.hiddenHud ||
        row.errors.length ||
        row.tick !== 0 ||
        stoppedAt > 0 ||
        resumedAt > 0 ||
        row.resources[4] !== 1
      )
        throw Error(JSON.stringify(row))
      await page.keyboard.press('Escape')
      await click('退出本局')
    }
  } finally {
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: watch.identifier })
  }
  return results
}
