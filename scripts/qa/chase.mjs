// ego-browser nodejs. Supply a fresh local dev title page at default sensitivity.
// Pass ?seed=... in the tab URL to repeat the maze. Real input timing can vary.
const size = 19,
  cell = 4.5,
  vision = 22,
  turn = Math.PI / 4
const directions = ['w', 'wd', 'd', 'sd', 's', 'sa', 'a', 'wa']
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const round = (x) => Math.round(x * 100) / 100
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle))
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const bearing = (a, b) => Math.atan2(b.x - a.x, b.z - a.z)
const tile = (p) => Math.floor(p.x / cell) + size * Math.floor(p.z / cell)
const centre = (i) => ({ x: ((i % size) + 0.5) * cell, z: (Math.floor(i / size) + 0.5) * cell })

// Only public terrain enters navigation. Check both faces at shared corners.
function clear(walls, from, to, pad = 0) {
  const dx = to.x - from.x,
    dz = to.z - from.z
  const left = Math.floor((Math.min(from.x, to.x) - pad) / cell)
  const right = Math.floor((Math.max(from.x, to.x) + pad) / cell)
  const bottom = Math.floor((Math.min(from.z, to.z) - pad) / cell)
  const top = Math.floor((Math.max(from.z, to.z) + pad) / cell)
  for (let z = bottom; z <= top; z++) {
    for (let x = left; x <= right; x++) {
      if (!walls[z * size + x]) continue
      let enter = 0,
        leave = 1
      for (const [d, p, index] of [
        [dx, from.x, x],
        [dz, from.z, z],
      ]) {
        const a = cell * index - pad - p,
          b = a + cell + 2 * pad
        if (!d) {
          if (a > 0 || b < 0) leave = -1
        } else {
          enter = Math.max(enter, Math.min(a / d, b / d))
          leave = Math.min(leave, Math.max(a / d, b / d))
        }
      }
      if (enter <= leave) return false
    }
  }
  return true
}

// Walk the shortest four-connected path, skipping only unobstructed turns.
function route(walls, me, goal) {
  const start = tile(me),
    end = tile(goal)
  const prev = new Int16Array(walls.length).fill(-1)
  const queue = [end]
  prev[end] = end
  for (let i = 0; i < queue.length && prev[start] < 0; i++) {
    const here = queue[i]
    for (const next of [here + 1, here - 1, here + size, here - size]) {
      if (walls[next] || prev[next] !== -1) continue
      prev[next] = here
      queue.push(next)
    }
  }
  if (prev[start] < 0) throw Error('Disconnected public map')
  const path = []
  for (let i = start; i !== end; i = prev[i]) path.push(centre(prev[i]))
  const pad = 0.42 * (1 + (me.level - 1) / 10) + 0.14
  const waypoint = [...path, goal].reverse().find((p) => clear(walls, me, p, pad))
  return { next: waypoint ?? path[0] ?? goal, cells: path.length }
}

// Serialize only player telemetry, HUD counters and the public crown.
// No non-leader positions, hidden inventory, AI state or future commands.
function observe() {
  const g = window.__debug.game,
    stats = window.__debug.stats()
  const p = g.actors[0],
    winner = g.rankings()[0]
  const legend = document.querySelector('.map-key em')?.textContent
  const label = document.querySelector('.enemy.leader:not([hidden]) b')?.textContent
  const leader =
    winner.id && winner.hp > 0 && legend === '榜首 · ' + winner.name
      ? { name: winner.name, x: winner.x, z: winner.z, level: winner.level, plate: label === winner.name }
      : null
  return {
    state: stats.state,
    tick: g.tick,
    time: g.time,
    camera: stats.camera,
    fallback: stats.fallback,
    expanded: !!document.querySelector('.intel.expanded'),
    legend,
    leader,
    blocked: !!document.querySelector('.crosshair.blocked'),
    short: !!document.querySelector('.crosshair.short'),
    me: {
      x: p.x,
      z: p.z,
      level: p.level,
      hp: p.hp,
      yaw: p.yaw,
      pitch: p.pitch,
      charge: p.charge,
      cooldown: p.cooldown,
      xp: p.xp,
      deaths: p.deaths,
      kills: p.kills,
    },
    shots: g.history.shots,
    hits: g.history.hits,
  }
}

function steer(s, target, prior, next, seen, onScreen) {
  const me = s.me,
    d = gap(me, target)
  const path = bearing(me, next)
  let yaw = bearing(me, target),
    pitch = -0.15
  // Steer exactly along the path while looking roughly toward the crown.
  const sector = Math.round(wrap(path - yaw) / turn)
  let keys = directions[(sector + 8) % 8]
  if (!seen) yaw = path - sector * turn
  else {
    const [cx, cy, cz] = s.camera
    const side = (cx - me.x) * Math.cos(me.yaw) - (cz - me.z) * Math.sin(me.yaw)
    const point = { x: target.x, z: target.z }
    // Estimate lead only from consecutive visible samples of this same life.
    if (prior?.onScreen && onScreen && s.time > prior.time && me.charge > 0.17) {
      const dt = s.time - prior.time
      const flight = Math.min(0.38, d / (8 + (40 * me.charge) / 0.9))
      point.x += clamp((target.x - prior.goal.x) / dt, -9, 9) * flight
      point.z += clamp((target.z - prior.goal.z) / dt, -9, 9) * flight
    }
    yaw = bearing(me, point) - Math.asin(clamp(side / Math.max(1, gap(me, point)), -0.6, 0.6))
    const chest = 1.07 * (1 + (target.level - 1) / 10)
    pitch = clamp(Math.atan2(chest - cy, Math.hypot(point.x - cx, point.z - cz)), -0.62, 0.38)
    if (d < 3.2) keys = 's'
    else if (s.blocked || !clear(s.walls, me, target, 0.18)) keys = directions[(sector + 8) % 8]
    else keys = onScreen && d < 14 ? '' : 'w'
  }
  return { keys, yaw, pitch }
}

export async function chase(page) {
  const url = new URL(await page.url())
  if (
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !(await page.evaluate(() => window.__debug?.stats().state === 'home'))
  ) {
    throw Error('Expected a dedicated local development title page')
  }
  await page.cdp('Emulation.setDeviceMetricsOverride', {
    width: 1920,
    height: 1080,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const row = (await page.snapshot()).split('\n').find((r) => r.includes('button[name="开始游戏"]'))
  const ref = row?.match(/@\d+/)?.[0]
  if (!ref) throw Error('Missing start button')
  await page.click(ref)
  await page.waitForFunction(
    () => !!document.querySelector('#role-select[open] [data-action="pick-role"][data-role="archer"]'),
    undefined,
    { timeout: 5000 },
  )
  {
    const roleRow = (await page.snapshot()).split('\n').find((r) => /button\[name="[^"]*弓箭手/.test(r))
    const roleRef = roleRow?.match(/@\d+/)?.[0]
    if (!roleRef) throw Error('Missing role button archer')
    await page.click(roleRef)
  }
  await page.waitForFunction(() => window.__debug.game?.time > 0.35, undefined, { timeout: 12000 })
  const { seed, walls } = await page.evaluate(() => ({
    seed: window.__debug.stats().seed,
    walls: Array.from(window.__debug.game.maze.walls),
  }))
  if (walls.length !== size * size) throw Error('Unexpected maze dimensions')
  const first = await page.evaluate(observe)
  const legs = [],
    releases = [],
    maps = [],
    samples = []
  const held = new Set()
  let left = false,
    right = false,
    cursor = [960, 540],
    turns = 0
  let prev,
    leg,
    state = first,
    readings = 0,
    moved = 0,
    toward = 0,
    walking = 0
  const deadline = Date.now() + 85000
  const setKeys = async (keys) => {
    for (const key of held)
      if (!keys.includes(key)) {
        await page.keyboard.up(key)
        held.delete(key)
      }
    for (const key of keys)
      if (!held.has(key)) {
        await page.keyboard.down(key)
        held.add(key)
      }
  }
  const move = async (x, y) => {
    await page.mouse.move(x, y, { label: '跟随公开榜首调整准星', steps: 1 })
    cursor = [x, y]
  }
  const rotate = async (me, plan) => {
    const dx = Math.round(wrap(plan.yaw - me.yaw) / 0.0027)
    const dy = Math.round((me.pitch - plan.pitch) / 0.0027)
    const [x, y] = cursor
    if (!right || x + dx < 20 || x + dx > 1900 || y + dy < 20 || y + dy > 1060) {
      if (right) await page.mouse.up({ button: 'right', label: '抬起右键' })
      await move(960 - Math.round(dx / 2), 540 - Math.round(dy / 2))
      await page.mouse.down({ button: 'right', label: '右键拖动转向' })
      right = true
    }
    if (dx || dy) {
      await move(cursor[0] + dx, cursor[1] + dy)
      turns++
    }
  }
  try {
    while (state.time - first.time < 60) {
      if (Date.now() > deadline || state.state !== 'playing' || !state.fallback)
        throw Error('Expected an uninterrupted match using right-button drag')
      const { me, leader, time, tick } = state
      const elapsed = time - first.time
      readings++
      const map = elapsed >= maps.length * 15 && maps.length < 4
      if (map) {
        await page.keyboard.down('m')
        await page.waitForFunction(() => !!document.querySelector('.intel.expanded'), undefined, {
          timeout: 1500,
        })
        maps.push(
          await page.evaluate(() => ({
            time: window.__debug.game.time,
            legend: document.querySelector('.map-key em')?.textContent,
            width: document.querySelector('.radar canvas').getBoundingClientRect().width,
          })),
        )
        await page.keyboard.up('m')
      }
      if (prev && me.hp && me.deaths === prev.deaths) {
        const step = gap(prev.me, me)
        moved += step
        if (prev.keys) {
          walking += step
          toward += gap(prev.me, prev.next) - gap(me, prev.next)
        }
      }
      if (!me.hp || !leader || leader.name !== leg?.leader || me.deaths !== prev?.deaths) {
        if (leg) leg.end = round(time)
        leg = undefined
        prev = undefined
      }
      if (!me.hp || !leader) {
        await setKeys('')
        if (!me.hp && left) {
          await page.mouse.up({ button: 'left', label: '阵亡后松开左键' })
          left = false
        }
      } else {
        const { next, cells } = route(walls, me, leader)
        const distance = gap(me, leader)
        const seen = distance <= vision && clear(walls, me, leader)
        const onScreen = seen && leader.plate
        if (!leg) {
          leg = {
            leader: leader.name,
            start: round(time),
            life: me.deaths + 1,
            initialDistance: round(distance),
            initialCells: cells,
            startedInSight: seen,
            nearest: round(distance),
            fewestCells: cells,
            firstSight: null,
            firstPlate: null,
          }
          legs.push(leg)
        }
        leg.nearest = Math.min(leg.nearest, round(distance))
        leg.fewestCells = Math.min(leg.fewestCells, cells)
        if (seen) leg.firstSight ??= round(time)
        if (onScreen) leg.firstPlate ??= round(time)
        const plan = steer({ ...state, walls }, leader, prev, next, seen, onScreen)
        await rotate(me, plan)
        await setKeys(plan.keys)
        if (onScreen && !left && !me.cooldown) {
          await page.mouse.down({ button: 'left', label: '看见榜首后拉弓' })
          left = true
        }
        if (
          left &&
          onScreen &&
          me.charge >= clamp(0.25 + 0.036 * distance, 0.33, 0.9) &&
          !state.short &&
          !state.blocked &&
          Math.abs(wrap(plan.yaw - me.yaw)) < 0.28
        ) {
          await page.mouse.up({ button: 'left', label: '向视野内的榜首松弦' })
          left = false
          releases.push({
            time: round(time),
            leader: leader.name,
            metres: round(distance),
            charge: round(me.charge),
            shotsBefore: state.shots,
            hitsBefore: state.hits,
          })
        }
        prev = { me, next, keys: plan.keys, time, deaths: me.deaths, goal: leader, onScreen }
      }
      if (elapsed >= samples.length) {
        samples.push({
          time: round(time),
          x: round(me.x),
          z: round(me.z),
          hp: me.hp,
          xp: me.xp,
          legend: state.legend,
          keys: prev?.keys ?? '',
          shots: state.shots,
          hits: state.hits,
        })
      }
      await page.waitForFunction(
        (t) => window.__debug.game.tick >= t || window.__debug.stats().state !== 'playing',
        tick + 6,
        { timeout: 2800 },
      )
      state = await page.evaluate(observe)
    }
  } finally {
    // Pause before dropping a remaining draw; cleanup must not fire an arrow.
    if (await page.evaluate(() => window.__debug.stats().state === 'playing'))
      await page.keyboard.press('Escape')
    await setKeys('')
    await page.keyboard.up('m')
    if (left) await page.mouse.up({ button: 'left', label: '结束拉弓' })
    if (right) await page.mouse.up({ button: 'right', label: '结束追踪' })
  }
  const last = await page.evaluate(observe)
  if (leg) leg.end = round(last.time)
  return {
    design: {
      seed,
      start: first.tick,
      end: last.tick,
      resolution: [1920, 1080],
      cell,
      vision,
      inputs: 'WASD, M, right drag, left draw and release. Default sensitivity.',
      pursuit: 'Replan on the public maze. New leg on crown change, death or loss of the public marker.',
      sight: 'Unobstructed within 22 m. Plate also requires the current leader nameplate on screen.',
      progress: 'Sum of distance closed to the previous waypoint per walking sample, excluding respawns.',
      limitations:
        'Sampled dev telemetry with precise positions, not pixel recognition or human aim. Hits and kills are player totals regardless of victim. Releases reflect the last visible sample.',
    },
    summary: {
      seconds: round(last.time - first.time),
      readings,
      turns,
      maps: maps.length,
      legs: legs.length,
      sightings: legs.filter((l) => l.firstSight !== null).length,
      approachedFromOutside: legs.filter((l) => !l.startedInSight && l.firstSight !== null).length,
      plates: legs.filter((l) => l.firstPlate !== null).length,
      movementM: round(moved),
      walkingM: round(walking),
      towardWaypointM: round(toward),
      releases: releases.length,
      shots: last.shots - first.shots,
      hits: last.hits - first.hits,
      kills: last.me.kills - first.me.kills,
      deaths: last.me.deaths - first.me.deaths,
      xp: last.me.xp,
    },
    maps,
    legs,
    releases,
    samples,
  }
}
