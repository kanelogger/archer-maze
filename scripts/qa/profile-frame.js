// Evaluate in a playing local dev tab. CPU scopes are inclusive. 'scene'
// includes command submission, not GPU completion. 'interval' is wall time.
;(async () => {
  const game = window.__debug?.game
  if (!game || window.__debug.stats().state !== 'playing') throw Error('Start a local dev match first')
  const path = '/src/scene/MatchSession.ts'
  const source = performance.getEntriesByType('resource').filter((r) => new URL(r.name).pathname === path).at(-1)
  const { MatchSession } = await import(source?.name ?? path)
  const proto = MatchSession.prototype
  const frame = proto.frame
  const restore = []
  const samples = []
  let row, previous
  function measure(object, method, field) {
    const original = object[method]
    const own = Object.hasOwn(object, method)
    restore.push(() => {
      if (own) object[method] = original
      else delete object[method]
    })
    object[method] = function (...args) {
      const start = performance.now()
      const result = original.apply(this, args)
      row[field] = (row[field] ?? 0) + performance.now() - start
      return result
    }
  }
  let timer
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Profile interrupted or tab inactive')), 18000)
      proto.frame = function (dt) {
        if (!this.ready || this.game !== game) return frame.call(this, dt)
        if (!restore.length) {
          const { coat, scarf, light } = this.world.assets
          measure(game, 'step', 'simulation')
          measure(this.world, 'render', 'world')
          measure(coat, 'drape', 'drape')
          measure(scarf, 'update', 'scarves')
          measure(coat, 'flush', 'coatFlush')
          measure(scarf, 'flush', 'scarfFlush')
          measure(light, 'update', 'lights')
          measure(this.scene, 'render', 'scene')
          measure(this.hud, 'render', 'hud')
        }
        const start = performance.now()
        row = { interval: start - previous }
        frame.call(this, dt)
        row.cpu = performance.now() - start
        if (previous) samples.push(row)
        previous = start
        if (samples.length === 270) resolve()
      }
    })
  } finally {
    clearTimeout(timer)
    proto.frame = frame
    for (const undo of restore) undo()
  }
  const rows = samples.slice(30)
  const report = {}
  // A high-refresh display can present a frame without a simulation step.
  for (const key of new Set(rows.flatMap((r) => Object.keys(r)))) {
    const ms = rows.map((r) => r[key] ?? 0).sort((a, b) => a - b)
    const round = (t) => Math.round(t * 1000) / 1000
    const q = (p) => round(ms[Math.floor(ms.length * p)])
    report[key] = { mean: round(ms.reduce((a, b) => a + b, 0) / ms.length), p50: q(.5), p95: q(.95), p99: q(.99) }
  }
  return { frames: rows.length, over33: rows.filter((r) => r.interval > 33.4).length, ms: report }
})()
