// In a development tab evaluate this file once, then call __bowPairs.run()
// until done. __bowPairs.result() returns the measurements. Offline only.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { center } = await import('/src/core/maze.ts')
  const { rng } = await import('/src/core/math.ts')
  const { SIZE, FULL_SPEED, TAP_SPEED } = await import('/src/config/balance.ts')
  const rate = 48000
  const seed = 710032
  const round = (v) => Math.round(1000 * v) / 1000
  const db = (power) => 10 * Math.log10(Math.max(power, 1e-15))
  // Both archers in each pair had the same playback-rate multiplier. Keep
  // draw, distance, firing time and the sequence of random variations equal.
  // The lighter and heavier limbs trade sides, always firing left then right.
  const trials = []
  const order = rng(seed)
  for (const pair of [
    [1, 5],
    [2, 6],
    [3, 7],
  ]) {
    for (const speed of [TAP_SPEED, FULL_SPEED]) {
      for (const scene of ['open', 'clash']) {
        const group = { pair, speed, scene, noise: Math.floor(order() * 1e8) }
        for (const mode of ['shared', 'individual']) {
          for (const swap of [false, true]) trials.push({ ...group, mode, swap })
        }
      }
    }
  }
  for (let i = trials.length - 1; i > 0; i--) {
    const j = Math.floor(order() * (i + 1))
    ;[trials[i], trials[j]] = [trials[j], trials[i]]
  }

  // A simple timbre contrast, not a model of human recognition. The only
  // input is final stereo PCM, including reverb, wind and any nearby impacts.
  // Which side has the larger share of low-frequency energy? No onset,
  // source buffer, actor ID, side label or gain is supplied to this decision.
  function observe(stereo) {
    let peak = 0,
      clips = 0
    const alpha = 1 - Math.exp((-2 * Math.PI * 800) / stereo.sampleRate)
    const fractions = [0, 1].map((channel) => {
      let first = 0,
        second = 0,
        low = 0,
        energy = 0
      for (const x of stereo.getChannelData(channel)) {
        if (!Number.isFinite(x)) throw Error('invalid output')
        first += alpha * (x - first)
        second += alpha * (first - second)
        low += second * second
        energy += x * x
        peak = Math.max(peak, Math.abs(x))
        if (Math.abs(x) >= 1) clips++
      }
      if (!energy) throw Error('silent output')
      return db(low / energy)
    })
    const contrast = fractions[0] - fractions[1]
    const prediction = contrast > 0 ? 'left' : contrast < 0 ? 'right' : 'tie'
    return { prediction, contrastDb: round(contrast), peakDb: round(db(peak ** 2)), clips }
  }

  async function render(t) {
    const graph = new OfflineAudioContext(2, rate * 0.75, rate)
    const audio = new SoundEngine()
    const game = new GameSimulation(seed)
    const origin = center(Math.floor(SIZE / 2) * (SIZE + 1))
    const listener = Object.assign(game.actors[0], origin, { yaw: 0 })
    game.maze.walls.fill(0)
    audio.ctx = graph
    audio.prepare(graph)
    for (let n = 0; n < 60 && (audio.layered.size < 2 || audio.accents.size < 5); n++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    if (audio.layered.size !== 2 || audio.accents.size !== 5) throw Error('missing local foley')
    // Disable only the new material response in the control condition.
    if (audio.bows.length !== 7) throw Error('missing bow bank')
    if (t.mode === 'shared') audio.bows = []
    audio.start(game)
    const clock = { currentTime: 0, sampleRate: rate }
    for (const method of ['createBufferSource', 'createGain', 'createBiquadFilter', 'createPanner']) {
      clock[method] = graph[method].bind(graph)
    }
    audio.ctx = clock
    audio.random = rng(t.noise)
    game.tick = 12 * (1 + (t.noise % 17))
    audio.update(game)
    clock.currentTime = 0.15
    const clash = t.scene === 'clash'
    const angle = ((clash ? 50 : 85) * Math.PI) / 180
    for (let i = 0; i < 2; i++) {
      const actor = t.pair[t.swap ? 1 - i : i]
      const x = origin.x + (i ? 1 : -1) * 3 * Math.sin(angle)
      const z = origin.z + 3 * Math.cos(angle)
      game.arrows.push({ owner: actor, age: 0, velocity: { x: 0, y: 0, z: t.speed } })
      audio.play({ type: 'shot', actor, x, y: 1.32, z }, listener)
    }
    if (audio.volley.length !== 2) throw Error('second bow not scheduled')
    if (clash) {
      const sign = t.noise % 2 ? 1 : -1
      clock.currentTime += 0.038
      audio.play({ type: 'impact', actor: 4, x: origin.x + sign * 3, y: 1.1, z: origin.z }, listener)
      clock.currentTime += 0.072
      audio.play(
        {
          type: 'hurt',
          actor: 4,
          x: origin.x + sign * 3,
          z: origin.z,
          value: 1,
          armorLost: 1,
        },
        listener,
      )
    }
    return observe(await graph.startRendering())
  }

  const records = []
  let busy = false,
    failed = false
  async function run() {
    if (busy || failed) return { error: busy ? 'busy' : 'previous failure' }
    busy = true
    const start = performance.now()
    try {
      for (let i = 0; i < 4 && records.length < trials.length; i++) {
        if (i && performance.now() - start > 480) break
        const trial = trials[records.length]
        let timer
        try {
          const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('render timeout')), 1500)
          })
          const result = await Promise.race([render(trial), timeout])
          const actual = trial.swap ? 'right' : 'left'
          records.push({ ...trial, ...result, actual, correct: actual === result.prediction })
        } finally {
          clearTimeout(timer)
        }
      }
      return { completed: records.length, done: records.length === trials.length }
    } catch (e) {
      failed = true
      return { error: String(e) }
    } finally {
      busy = false
    }
  }
  function result() {
    const summary = []
    for (const mode of ['shared', 'individual']) {
      for (const scene of ['open', 'clash']) {
        const rows = records.filter((r) => r.mode === mode && r.scene === scene)
        const mean = rows.reduce((s, r) => s + r.contrastDb * (r.swap ? -1 : 1), 0)
        summary.push({
          mode,
          scene,
          trials: rows.length,
          correct: rows.filter((r) => r.correct).length,
          signedContrastDb: rows.length ? round(mean / rows.length) : null,
        })
      }
    }
    return {
      design: {
        seed,
        rate,
        duration: 0.75,
        distance: 3,
        openDegrees: 85,
        clashDegrees: 50,
        detector: 'Larger relative energy through two 800 Hz low-pass stages on complete stereo output.',
        task: 'Locate the darker of two simultaneous bows with matched pitch multipliers. Ties are misses.',
        limitation: 'Controlled spectral contrast, not a human listening test or seven-way identification.',
      },
      summary,
      clips: records.reduce((n, r) => n + r.clips, 0),
      peakDb: records.length ? Math.max(...records.map((r) => r.peakDb)) : null,
      records,
    }
  }
  window.__bowPairs = { run, result }
  return { ready: true, trials: trials.length, autoStarted: false }
})()
