// Run in a dedicated ego-lite tab. Each case uses the actual packaged title
// and its guide. Never alter the page clock, simulate a match or open a port.
export async function guideStart(page, sources) {
  if (!sources.length || sources.some((url) => !url.startsWith('file:///') || !url.endsWith('.html')))
    throw Error('Expected local single-file builds')
  const listen = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      if (!${JSON.stringify(sources)}.includes(location.href)) return
      const trace = window.titleProbe = {
        errors: [], blockers: [], uploads: 0, drawn: 0, slices: 0, quietFrames: 0
      }
      addEventListener('error', e => trace.errors.push(e.message))
      addEventListener('unhandledrejection', e => trace.errors.push(String(e.reason)))
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        new PerformanceObserver(list=>{
          for (const e of list.getEntries()) trace.blockers.push([e.startTime,e.duration])
        }).observe({type:'longtask'})
      }
      const gpu = WebGL2RenderingContext.prototype
      const tex = gpu.texImage2D
      gpu.texImage2D = function(...args) {
        if(args.some(x=>x instanceof HTMLImageElement)) trace.uploads++
        return tex.apply(this,args)
      }
      for(const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']) {
        const draw=gpu[key]
        gpu[key]=function(...args){
          trace.drawn++
          return draw.apply(this,args)
        }
      }
      const pending = new Set()
      const idle = window.requestIdleCallback.bind(window)
      const cancel = window.cancelIdleCallback.bind(window)
      window.requestIdleCallback = (callback, options) => {
        const id=idle(budget=>{
          pending.delete(id)
          trace.slices++
          trace.quietFrames=0
          callback(budget)
        }, options)
        pending.add(id)
        return id
      }
      window.cancelIdleCallback=id=>{pending.delete(id);cancel(id)}
      addEventListener('click', e=>{
        if (!e.target.closest('[data-action=pick-role]')) return
        trace.click=performance.now()
        trace.beforeDraws=trace.drawn
        trace.beforeUploads=trace.uploads
        trace.beforeHud=document.querySelector('#hud').hidden
      },true)
      const frame=()=>{
        if(!trace.click) {
          if(trace.uploads===10&&!pending.size)trace.quietFrames++
          else trace.quietFrames=0
        } else if(trace.drawn && document.querySelector('.clock b') && document.querySelector('#loading').hidden) {
          trace.firstMs=performance.now()-trace.click
          return
        }
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })()`,
  })
  const click = async (name) => {
    const snap = await page.snapshot()
    const line = snap.split('\n').find((v) => v.includes('button[name="' + name + '"]'))
    const ref = line?.match(/@\d+/)?.[0]
    if (!ref) throw Error(snap)
    await page.click(ref)
  }
  const results = []
  try {
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    })
    for (const source of sources) {
      await page.goto(source)
      await click('玩法指南')
      await page.waitForFunction(
        () => window.titleProbe.quietFrames >= 4 && document.querySelector('#panel[open] .guide'),
        undefined,
        { timeout: 12000 },
      )
      await click('知道了')
      await click('开始游戏')
      await page.waitForFunction(
        () => !!document.querySelector('#role-select[open] [data-action="pick-role"][data-role="archer"]'),
        undefined,
        { timeout: 5000 },
      )
      {
        const snap = await page.snapshot()
        const line = snap.split('\n').find((v) => /button\[name="[^"]*弓箭手/.test(v))
        const ref = line?.match(/@\d+/)?.[0]
        if (!ref) throw Error(snap)
        await page.click(ref)
      }
      await page.waitForFunction(() => window.titleProbe.firstMs > 0, undefined, { timeout: 10000 })
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.querySelector('#panel[open] #sensitivity'))
      const sample = await page.evaluate(() => {
        const { beforeDraws, beforeUploads, beforeHud, click, slices, blockers, firstMs, errors } =
          window.titleProbe
        return {
          beforeDraws,
          beforeUploads,
          beforeHud,
          click,
          slices,
          firstMs,
          errors,
          debug: Boolean(window.__debug),
          longTasks: blockers.map(([start, duration]) => [Math.round(start - click), duration]),
        }
      })
      if (sample.beforeDraws || !sample.beforeHud || sample.errors.length || sample.debug)
        throw Error(JSON.stringify(sample))
      results.push(sample)
      console.log(sample)
    }
  } finally {
    await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: listen.identifier })
  }
  return results
}
