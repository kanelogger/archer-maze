import { pickRole } from './pick-role.mjs'

// Run on a dedicated ego-lite tab at a local Vite development title.
// Pass null for a random map. The pilot uses DOM input only.
// No score, clock, spawn or AI overrides.
export async function liveMatch(page, role, seed = 1) {
  const url = new URL(await page.url())
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw Error('Expected a local dev server')
  url.search = seed === null ? '' : '?seed=' + seed
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false,
  })
  await page.goto(url.href)
  // Vite and the scene load more resources than the default timing buffer holds.
  await page.evaluate(() => performance.setResourceTimingBufferSize(4000))
  const snap = await page.snapshot()
  const start = snap.split('\n').find(s => s.includes('button[name="开始游戏"]'))?.match(/@\d+/)?.[0]
  if (!start || snap.includes('排行榜') || !await page.evaluate(() => window.__debug?.stats().state === 'home')) throw Error(snap)
  await page.click(start)
  await pickRole(page, role)
  await page.waitForFunction(() => window.__debug?.stats().time > .35, undefined, { timeout: 18000 })
  await page.evaluate(async () => {
    const game = __debug.game
    const { play } = await import('/scripts/qa/player-input.ts')
    const run = window.inputReport = { dt: [], draw: 0, ms: 0, closeTicks: 0, errors: [], visible: true }
    addEventListener('error', e => run.errors.push(e.message))
    addEventListener('unhandledrejection', e => run.errors.push(String(e.reason)))
    addEventListener('visibilitychange', () => { if (document.hidden) run.visible = false })
    const trial = window.trial = play()
    let start = 0, last = 0, tick = -1
    function frame(t) {
      if (!start) start = t
      if (last) run.dt.push(t - last)
      last = t
      run.ms = t - start
      if (tick !== game.tick) {
        tick = game.tick
        const stats = __debug.stats()
        run.draw = Math.max(run.draw, stats.drawCalls)
        if (stats.closeMix > .58) run.closeTicks++
      }
      if (!game.done && trial.report().running) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  // At low frame rates the fixed-step cap can stretch five game minutes.
  await page.waitForFunction(() => !!window.trial && !trial.report().running, undefined, { timeout: 600000 })
  const report = await page.evaluate(() => {
    const g = __debug.game
    const player = g.actors[0]
    const { dt, ...status } = inputReport
    dt.sort((a, b) => a - b)
    return {
      ...status, ...trial.report(), final: __debug.stats(),
      frames: dt.length, fps: dt.length * 1000 / status.ms,
      p95: dt[Math.floor(.95 * dt.length)], p99: dt[Math.floor(.99 * dt.length)],
      worst: dt.at(-1), slow: dt.filter(v => v > 33.4).length,
      rank: g.rankings().indexOf(player) + 1, kills: player.kills, deaths: player.deaths, xp: player.xp,
    }
  })
  if (report.final.state !== 'results' || report.final.time !== 300 || report.role !== role ||
      (seed !== null && report.final.seed !== seed) || report.final.width !== 1920 || report.final.height !== 1080 ||
      report.errors.length || !report.visible || !report.hits || !report.modes.chase)
    throw Error('Incomplete run: ' + JSON.stringify(report))
  await checkSoloResults(page)
  return report
}

export async function checkSoloResults(page) {
  const results = await page.evaluate(() => {
    const panel = document.querySelector('#panel[open]')
    if (!panel) throw Error('Missing results dialog')
    const rows = Array.from(panel.querySelectorAll('#result-standings tbody tr'))
    const game = window.__debug.game
    return {
      tabs: Array.from(panel.querySelectorAll('[role="tab"]'), tab => tab.textContent),
      rows: rows.length,
      correctRank: rows.findIndex(row => row.classList.contains('me')) === game.rankings().indexOf(game.actors[0]),
      finalXP: panel.querySelector('.recap output')?.textContent.includes('你 ' + game.actors[0].xp + ' XP'),
      submissions: panel.querySelectorAll('form').length,
      requests: performance.getEntriesByType('resource').filter(entry =>
        new URL(entry.name).pathname.startsWith('/api/leaderboard')).length,
    }
  })
  if (results.tabs.join('/') !== '本局排名/战局回顾' || results.rows !== 8 ||
      !results.correctRank || !results.finalXP || results.submissions || results.requests)
    throw Error('Unexpected solo results: ' + JSON.stringify(results))
}
