// Run in ego-browser nodejs with a dedicated ego-lite Page and local Vite
// development builds. One simulation tick per render makes runs comparable.
// const { gpu } = await import('/absolute/project/scripts/qa/gpu.mjs')
// const a = 'http://127.0.0.1:5217/', b = 'http://127.0.0.1:5218/'
// console.log(await gpu(page, { url: a, compare: b, frames: 900, out: '/absolute/report' }))
// Use stills: [1, 120, 505] instead of frames for a separate, untimed
// capture of the WebGL canvas. The caller owns the Page and task lifetime.
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { pickRole } from './pick-role.mjs'

function distribution(list) {
  if (!list.length) return null
  const sorted = [...list].sort((a, b) => a - b)
  const at = p => +sorted[Math.floor((sorted.length - 1) * p)].toFixed(3)
  return {
    n: list.length, mean: +(list.reduce((a,b) => a + b, 0) / list.length).toFixed(3),
    p50: at(.5), p95: at(.95), p99: at(.99), max: at(1),
  }
}

async function exercise({ frames, stills }) {
  const audit = window.__gpuTrial
  const { play } = await import('/scripts/qa/player-input.ts')
  const canvas = document.querySelector('#world')
  const gl = canvas.getContext('webgl2')
  const ext = !stills.length && gl.getExtension('EXT_disjoint_timer_query_webgl2')
  const renderer = gl.getExtension('WEBGL_debug_renderer_info')
  const info = {
    renderer: renderer && gl.getParameter(renderer.UNMASKED_RENDERER_WEBGL),
    msaa: gl.getParameter(gl.SAMPLES), timer: !!ext, userAgent: navigator.userAgent,
    width: canvas.width, height: canvas.height,
  }
  const samples = [], poses = [], pending = [], gpu = [], disjoint = [], links = []
  const undo = []
  const save = name => {
    const fn = gl[name]
    const own = Object.hasOwn(gl, name)
    undo.push(() => { if (own) gl[name] = fn; else delete gl[name] })
    return fn.bind(gl)
  }
  let row
  if (!stills.length) {
    const link = save('linkProgram')
    gl.linkProgram = p => { links.push(samples.length + 1); return link(p) }
    // Count actual GL submissions including shadow and glow, with and
    // without instancing. The game draws triangles, not strips or fans.
    for (const method of ['drawElements', 'drawElementsInstanced', 'drawArrays', 'drawArraysInstanced']) {
      const draw = save(method)
      const indexed = method.startsWith('drawElements'), instances = method.endsWith('Instanced')
      gl[method] = (mode, a, b, c, d) => {
        if (row) {
          row.draws++
          if (mode === gl.TRIANGLES) row.triangles += (indexed ? a : b) * (instances ? indexed ? d : c : 1) / 3
        }
        if (indexed) return instances ? draw(mode,a,b,c,d) : draw(mode,a,b,c)
        return instances ? draw(mode,a,b,c) : draw(mode,a,b)
      }
    }
  }

  function harvest() {
    if (!pending.length) return
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      for (const { id, query } of pending) {
        disjoint.push(id)
        gl.deleteQuery(query)
      }
      pending.length = 0
    }
    while (pending.length && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      const { id, query } = pending.shift()
      gpu.push({ id, ms: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 })
      gl.deleteQuery(query)
    }
  }
  const trial = play(frames / 60)
  audit.stop = () => {
    trial.stop()
    for (const restore of undo) restore()
    for (const { query } of pending) gl.deleteQuery(query)
    pending.length = 0
    undo.length = 0
  }
  const { session } = audit
  const original = session.frame.bind(session)
  let last
  audit.plates = {}
  audit.moving = true
  const done = new Promise(resolve => {
    session.frame = dt => {
      const id = samples.length + 1
      if (id > frames) {
        audit.moving = false
        session.frame = original
        trial.stop()
        resolve()
        return original(0)
      }
      if (id % 4 === 0) harvest()
      const now = performance.now()
      row = { id, interval: last ? now - last : 0, draws: 0, triangles: 0 }
      last = now
      const query = ext && (id - 1) % 3 === 0 ? gl.createQuery() : null
      if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query)
      const start = performance.now()
      original(dt)
      row.cpu = performance.now() - start
      if (query) {
        gl.endQuery(ext.TIME_ELAPSED_EXT)
        pending.push({ id, query })
      }
      samples.push(row)
      row = undefined
      if (id % 30 === 0 || stills.includes(id)) {
        const { x, z, yaw, pitch, hp, xp } = session.game.actors[0]
        poses.push([id, session.game.tick, x, z, yaw, pitch, hp, xp])
      }
      if (stills.includes(id)) audit.plates[id] = canvas.toDataURL('image/png').split(',')[1]
    }
  })
  // Leave the ego-lite call free while the GPU and the pilot advance.
  done.then(async () => {
    for (let n = 0; n < 60 && pending.length; n++) {
      await new Promise(requestAnimationFrame)
      harvest()
    }
    audit.result = {
      info, trial: trial.report(), poses, samples: stills.length ? [] : samples, gpu, disjoint, links,
      pending: pending.length, glError: gl.getError(),
    }
  }).catch(e => { audit.errors.push(String(e)) }).finally(audit.stop)
}

async function attach() {
  const file = '/src/scene/MatchSession.ts'
  const url = performance.getEntriesByType('resource').filter(r => new URL(r.name).pathname === file).at(-1)
  const { MatchSession } = await import(url?.name || file)
  const proto = MatchSession.prototype, frame = proto.frame
  const audit = window.__gpuTrial = { errors: [], moving: false }
  const report = console.error
  console.error = (...parts) => {
    audit.errors.push(parts.map(String).join(' ').slice(0, 500))
    report.apply(console, parts)
  }
  const click = event => {
    if (event.target.closest('[data-action="pick-role"]')) audit.clicked = performance.now()
  }
  addEventListener('click', click, true)
  const record = e => audit.errors.push(e.error?.stack ?? e.reason?.stack ?? e.message ?? String(e.reason))
  addEventListener('error', record)
  addEventListener('unhandledrejection', record)
  proto.frame = function(dt) {
    if (audit.session !== this) {
      audit.session = this
      const engine = this.scene.getEngine()
      const clock = engine.getDeltaTime
      engine.getDeltaTime = () => this.ready && (this.game.tick < 18 || audit.moving) ? 1000 / 60 : 0
      audit.restore = () => {
        audit.stop?.()
        proto.frame = frame
        delete this.frame
        engine.getDeltaTime = clock
        console.error = report
        removeEventListener('click', click, true)
        removeEventListener('error', record)
        removeEventListener('unhandledrejection', record)
        delete window.__gpuTrial
      }
    }
    const result = frame.call(this, !this.ready ? dt : (this.game.tick < 18 || audit.moving) ? 1 / 60 : 0)
    if (this.ready) audit.ready ??= performance.now()
    if (this.game.tick === 18) audit.tick18 ??= performance.now()
    return result
  }
}

function local(source, seed) {
  const url = new URL(source)
  if (url.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(url.hostname))
    throw Error('Expected a local Vite development build')
  url.searchParams.set('seed', String(seed))
  return url.href
}

export async function gpu(page, {
  url, compare, role = 'archer', seed = 1, width = 1920, height = Math.round(width * 9 / 16),
  out, stills = [], frames = stills.length ? Math.max(...stills) : 900,
  order = compare ? (stills.length ? 'AB' : 'ABBA') : 'A',
} = {}) {
  if (!(compare ? /^[AB]+$/ : /^A+$/).test(order)) throw Error('Set compare to use B')
  if (!['assassin','archer'].includes(role)) throw Error('Expected archer or assassin')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw Error('Expected a uint32 seed')
  if (!Number.isInteger(frames) || frames < (stills.length ? 1 : 61) || frames >= 18000 - 18 ||
      stills.some(n => !Number.isInteger(n) || n < 1 || n > frames)) throw Error('Invalid frame range')
  if ((out || stills.length) && (!out || !isAbsolute(out))) throw Error('Expected absolute output directory')
  if (out) await mkdir(out, { recursive: true })
  const sites = { A: local(url ?? await page.url(), seed), B: compare && local(compare, seed) }
  const runs = []
  await page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  for (const tag of order) {
    const run = runs.length + 1
    await page.goto(sites[tag])
    await page.waitForFunction(() => window.__debug?.stats().state === 'home', undefined, { timeout: 18000 })
    const home = await page.snapshot()
    const ref = home.split('\n').find(s => s.includes('button[name="开始游戏"]'))?.match(/@\d+/)?.[0]
    if (!ref) throw Error(home)
    await page.evaluate(attach)
    await page.click(ref)
    await pickRole(page, role)
    await page.waitForFunction(() => window.__gpuTrial?.session?.game.tick === 18,
      undefined, { timeout: 22000 })
    const times = await page.evaluate(() => {
      const { clicked, ready, tick18 } = window.__gpuTrial
      return { clickToReady: +(ready - clicked).toFixed(1), clickToTick18: +(tick18 - clicked).toFixed(1) }
    })
    await page.evaluate(exercise, { frames, stills })
    await page.waitForFunction(() => {
      const audit = window.__gpuTrial
      return !!audit?.result || !!audit?.errors.length || document.hidden || !!document.querySelector('#panel[open]')
    }, undefined, { timeout: 18000 + frames * 80 })
    const { result: data, errors } = await page.evaluate(() => {
      const { result, errors } = window.__gpuTrial
      return { result, errors }
    })
    if (!data || errors.length || data.glError || data.trial.skipped ||
        data.info.width !== width || data.info.height !== height ||
        (!stills.length && data.samples.some(s => !s.draws))) {
      await page.evaluate(() => window.__gpuTrial.restore())
      await page.cdp('Emulation.clearDeviceMetricsOverride', {})
      throw Error('Interrupted or invalid render ' + JSON.stringify({
        gl: data?.glError, errors, trial: data?.trial, info: data?.info,
      }))
    }
    await page.keyboard.press('Escape')
    for (const id of stills) {
      const length = await page.evaluate(i => window.__gpuTrial.plates[i].length, id)
      const chunks = []
      for (let pos = 0; pos < length; pos += 1048576) {
        const part = await page.evaluate(({ id, pos }) =>
          window.__gpuTrial.plates[id].slice(pos, pos + 1048576), { id, pos })
        chunks.push(Buffer.from(part, 'base64'))
      }
      await writeFile(resolve(out, tag + run + '-' + role + '-' + id + '.png'), Buffer.concat(chunks))
    }
    await page.evaluate(() => window.__gpuTrial.restore())
    const warm = data.samples.slice(60)
    const different = runs.length && data.poses.find((pose, i) =>
      pose.some((v, j) => v !== runs[0].poses[i][j]))
    const summary = {
      tag, run, seed, role, frames, ...times, ...data.info,
      samePathAsFirst: !different, firstDifferentSample: different ? different[0] : null,
      shaderLinks: data.links,
      cpu: distribution(warm.map(s => s.cpu)), gpu: distribution(data.gpu.filter(x => x.id > 60).map(x => x.ms)),
      triangles: distribution(warm.map(s => s.triangles)), draws: distribution(warm.map(s => s.draws)),
      interval: distribution(warm.map(s => s.interval)),
      over33: data.samples.filter(s => s.interval > 33.4).map(s => [s.id, +s.interval.toFixed(2)]),
      disjoint: data.disjoint.length, pending: data.pending, skipped: data.trial.skipped,
    }
    runs.push({ summary, ...data })
    if (out) await writeFile(resolve(out, 'gpu.json'), JSON.stringify(runs))
  }
  await page.cdp('Emulation.clearDeviceMetricsOverride', {})
  return runs.map(r => r.summary)
}
