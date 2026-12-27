// Blind paired holdout for the new attack envelope. Keep the same azimuth
// classifier and time windows as spatial-mix.js. No information from the
// live game, adjacent tests or other tabs is used by these offline graphs.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { rng } = await import('/src/core/math.ts')
  const { center } = await import('/src/core/maze.ts')
  const { SIZE } = await import('/src/config/balance.ts')
  const { bowBodies } = await import('/src/audio/BowBody.ts')
  const { resonate: candidate } = await import('/scripts/qa/alternate-bows.ts')
  const rate = 48000,
    seed = 1317147,
    random = rng(seed),
    rad = Math.PI / 180
  const cases = [['open'], ['melee']]
  const probes = []
  for (let actor = 1; actor <= 7; actor++) {
    for (const [name] of cases) {
      for (const base of [-158, -119, -78, -48, -20, 0, 20, 48, 78, 119, 158, 180]) {
        const angle = [0, 180].includes(base) ? base : base + (random() - 0.5) * 13
        const trial = {
          id: probes.length / 2,
          actor,
          name,
          angle,
          range: 1.6 + 4.6 * random(),
          speed: 8 + 40 * random(),
          side: random() < 0.5 ? -1 : 1,
          foe: 1.6 + 4.8 * random(),
          phase: Math.floor(random() * 17),
          noise: Math.floor(random() * 2 ** 30),
        }
        probes.push({ ...trial, bow: 'previous' }, { ...trial, bow: 'candidate' })
      }
    }
  }
  for (let i = probes.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[probes[i], probes[j]] = [probes[j], probes[i]]
  }
  // The classifier receives only the two PCM channels. No position, yaw,
  // signal type, stimulus order or class label is available while inferring.
  const db = (e) => 10 * Math.log10(Math.max(e, 1e-16))
  const round = (v) => Math.round(v * 100) / 100
  function classify(L, R) {
    let left = 0,
      right = 0,
      high = 0,
      clip = 0,
      peak = 0
    for (let i = 1; i < L.length; i++) {
      left += L[i] * L[i]
      right += R[i] * R[i]
      high += (L[i] - L[i - 1]) ** 2 + (R[i] - R[i - 1]) ** 2
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]))
      if (Math.abs(L[i]) >= 1 || Math.abs(R[i]) >= 1) clip++
    }
    let start = 0
    while (start < L.length && Math.max(Math.abs(L[start]), Math.abs(R[start])) < 0.05 * peak) start++
    const ild = db(right) - db(left)
    let best = -2,
      lag = 0
    // Positive lag means the right channel leads the left.
    for (let delay = -39; delay <= 39; delay++) {
      let xy = 0,
        xx = 0,
        yy = 0
      for (let i = Math.max(42, start - 96); i < Math.min(start + 1248, L.length - 42); i++) {
        const l = L[i + delay],
          r = R[i]
        xy += l * r
        xx += l * l
        yy += r * r
      }
      const cc = xy / Math.sqrt(xx * yy + 1e-24)
      if (cc > best) {
        best = cc
        lag = delay
      }
    }
    const itdUs = (lag * 1e6) / rate
    const silent = peak < 1e-6
    const label = silent
      ? 'silent'
      : Math.abs(ild) < 0.95 && Math.abs(lag) <= 3
        ? 'centre'
        : (Math.abs(ild) > 1.5 ? ild : lag) > 0
          ? 'right'
          : 'left'
    return {
      label,
      ild: round(ild),
      itdUs: round(itdUs),
      cc: round(best),
      peak: round(db(peak ** 2)),
      rms: round(db((left + right) / (2 * L.length))),
      deltaPower: round(db(high / (left + right + 1e-21))),
      clip,
    }
  }
  // One isolated, fixed 875ms offline render for each trial. No suspension,
  // context mutating, pre-render playback, queued animation or timer loop.
  async function runOne(index) {
    const { id, name, range, angle, side, foe, actor, speed, phase, noise, bow } = probes[index]
    const graph = new OfflineAudioContext(2, 42000, rate)
    const audio = new SoundEngine(),
      game = new GameSimulation(seed)
    const tile = Math.floor(SIZE / 2) * (SIZE + 1),
      origin = center(tile)
    const player = game.actors[0]
    Object.assign(player, origin, { yaw: -angle * rad })
    const walls = game.maze.walls
    walls.fill(0)
    if (name.startsWith('lane') || name.startsWith('wall')) {
      for (let row = 1; row < SIZE - 1; row++) {
        const i = row * SIZE + Math.floor(SIZE / 2)
        walls[i - 1] = walls[i + 1] = 1
      }
    }
    if (name.startsWith('wall')) walls[tile + SIZE] = 1
    audio.ctx = graph
    audio.prepare(graph)
    // Each trial starts from identical dry contacts. The device-rate foley
    // is decoded asynchronously, after we install the matching body response.
    if (bow === 'candidate') {
      const a = audio.buffers.get('shot').getChannelData(0)
      const alternate = graph.createBuffer(1, a.length, rate)
      candidate(a, rate, bowBodies[actor - 1], alternate.getChannelData(0))
      audio.bows[actor - 1] = alternate
    }
    for (let n = 0; n < 30 && (audio.layered.size < 2 || audio.accents.size < 5); n++)
      await new Promise((resolve) => setTimeout(resolve, 10))
    if (audio.layered.size !== 2 || audio.accents.size !== 5)
      throw Error('Local foley did not load within 300ms.')
    audio.start(game)
    // The game calls start(currentTime+propagationDelay). Feed its scheduler
    // explicit timestamps before native offline rendering, never changing the
    // browser's global clock or the real game. All nodes belong to graph.
    const clock = { currentTime: 0, sampleRate: rate }
    for (const factory of ['createBufferSource', 'createGain', 'createBiquadFilter', 'createPanner']) {
      clock[factory] = graph[factory].bind(graph)
    }
    audio.ctx = clock
    audio.random = rng(noise)
    const originTime = 0.42
    const at = (offset, fn) => {
      clock.currentTime = originTime + offset
      fn()
    }
    const localOffset = (turn, d, y) => ({
      x: origin.x + d * Math.sin((turn - angle) * rad),
      y,
      z: origin.z + d * Math.cos((turn - angle) * rad),
    })
    // Vary ambient phase across the shuffled trials. Leave wind, room,
    // spatial panning, original foley and the final limiter active.
    game.tick = 12 * phase
    at(-0.42, () => audio.update(game))
    at(-0.21, () => {
      game.tick += 12
      audio.update(game)
    })
    at(0, () => {
      game.tick += 12
      audio.update(game)
      game.arrows.push({
        owner: actor,
        age: 0,
        x: origin.x,
        y: 1.32,
        z: origin.z + range,
        velocity: { x: 0, y: 0, z: -speed },
      })
      audio.play({ type: 'shot', actor, x: origin.x, y: 1.32, z: origin.z + range }, player)
      game.arrows.length = 0
    })
    if (name === 'melee') {
      at(0.04, () => audio.play({ type: 'impact', actor: 2, ...localOffset(side * 63, foe, 1.32) }, player))
      at(0.107, () => {
        game.actors[3].armor = 2
        audio.play(
          { type: 'hurt', actor: 3, source: 2, ...localOffset(-side * 87, 3.4, 1.2), armorLost: 1, value: 1 },
          player,
        )
      })
      at(0.161, () => audio.play({ type: 'xp', actor: 0, ...origin, value: 1 }, player))
    }
    at(0.218, () => {
      game.tick += 12
      audio.update(game)
    })
    const pcm = await graph.startRendering()
    const start = originTime * rate
    const slice = (seconds) =>
      [0, 1].map((c) => pcm.getChannelData(c).subarray(start, start + seconds * rate))
    const full = classify(...slice(0.35)),
      early = classify(...slice(0.08))
    const expected = angle === 0 || angle === 180 ? 'centre' : angle < 0 ? 'left' : 'right'
    return {
      index,
      id,
      bow,
      actor,
      speed,
      range,
      name,
      azimuth: angle,
      expected,
      interferenceSide: name === 'melee' ? side : 0,
      ...full,
      early: early.label,
      correct: expected === full.label,
      earlyCorrect: expected === early.label,
    }
  }
  function report(rows) {
    if (!rows.length) return { trials: 0 }
    const lat = rows.filter((r) => r.expected !== 'centre')
    const rms = rows.map((r) => r.rms).sort((a, b) => a - b)
    return {
      trials: rows.length,
      correct: rows.filter((r) => r.correct).length,
      earlyCorrect: rows.filter((r) => r.earlyCorrect).length,
      lateral: lat.length,
      lateralCorrect: lat.filter((r) => r.correct).length,
      lateralIld: lat.filter((r) => Math.sign(r.azimuth) === Math.sign(r.ild)).length,
      lateralItd: lat.filter((r) => Math.sign(r.azimuth) === Math.sign(r.itdUs)).length,
      medianRms: round((rms[Math.floor((rms.length - 1) / 2)] + rms[Math.floor(rms.length / 2)]) / 2),
    }
  }
  const data = new Array(probes.length)
  function result() {
    const scored = data.filter(Boolean)
    return {
      summary: {
        protocol:
          'Independent 875ms offline graphs. Blind left/centre/right, primary 350ms, diagnostic 80ms; ambient, local foley and room present. Not a human hearing test.',
        seed,
        sampleRate: rate,
        byVersion: Object.fromEntries(
          ['previous', 'candidate'].map((k) => [k, report(scored.filter((r) => r.bow === k))]),
        ),
        conditions: Object.fromEntries(
          cases.flatMap(([k]) =>
            ['previous', 'candidate'].map((v) => [
              k + '-' + v,
              report(scored.filter((p) => p.name === k && p.bow === v)),
            ]),
          ),
        ),
        peakDb: scored.length ? Math.max(...scored.map((x) => x.peak)) : null,
        clips: scored.reduce((n, p) => n + p.clip, 0),
      },
      scored,
    }
  }
  let busy = false,
    failed = false
  async function run(request = 2, start = data.findIndex((x) => !x)) {
    if (busy || failed)
      return { error: busy ? 'busy' : 'stopped after error; inspect failure before restarting' }
    if (start === -1) return { done: true, completed: data.length }
    if (!Number.isInteger(start) || start < 0 || start >= probes.length) throw Error('Invalid index')
    const count = Math.min(4, Math.max(1, Math.floor(Number(request) || 1)))
    busy = true
    const t0 = performance.now()
    let n = 0,
      error
    try {
      for (let i = start; i < Math.min(data.length, start + count); i++) {
        if (n > 0 && performance.now() - t0 > 560) break
        if (data[i]) continue
        let timeout
        try {
          const limit = new Promise((_, reject) => {
            timeout = setTimeout(() => reject(Error('single offline trial exceeded 1100ms')), 1100)
          })
          data[i] = await Promise.race([runOne(i), limit])
          n++
        } finally {
          clearTimeout(timeout)
        }
      }
    } catch (e) {
      failed = true
      error = String(e)
    } finally {
      busy = false
    }
    const completed = data.filter(Boolean).length
    return {
      done: completed === data.length,
      completed,
      batch: n,
      next: data.findIndex((x) => !x),
      ms: Math.round(performance.now() - t0),
      error,
    }
  }
  window.__releaseSweep = { run, result }
  return { ready: true, trials: probes.length, autoStarted: false }
})()
