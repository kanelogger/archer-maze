// Independent benchmark, not a replacement for the existing stereo mix metric.
// Detector input is the same clean template for every trial and two final PCM
// channels. No timestamps, trial order, azimuth, range or mixer data are inputs.
;(async () => {
  const sampleRate = 48000,
    searchRate = 12000
  const db = (x) => 10 * Math.log10(Math.max(1e-16, x))
  const round = (x) => Math.round(x * 100) / 100
  const fftSize = 1024
  const threshold = 0.59
  const maxTimingError = 30
  const bands = [420, 7500]
  const tau = 2 * Math.PI

  function resample(signal, speed = 1) {
    const out = new Float32Array(Math.floor((signal.length - 1) / (4 * speed)))
    let old = 0
    for (let i = 0; i < out.length; i++) {
      let v = 0
      for (let j = 0; j < 4; j++) {
        const p = (4 * i + j) * speed,
          k = Math.floor(p)
        v += (signal[k] + (signal[k + 1] - signal[k]) * (p - k)) * 0.25
      }
      out[i] = v - 0.72 * old
      old = v
    }
    return out
  }

  function template(dry, speed) {
    const x = resample(dry, speed)
    let peak = 0
    for (let i = 1; i < x.length; i++) if (Math.abs(x[i]) > Math.abs(x[peak])) peak = i
    const data = new Float32Array(192)
    let power = 0
    for (let i = 0; i < data.length; i++) {
      const v = x[peak + i - 48] || 0
      data[i] = v
      power += v * v
    }
    const norm = Math.sqrt(power) + 1e-12
    for (let i = 0; i < data.length; i++) data[i] /= norm
    return { peak, speed, data }
  }

  // Short-window matched filter. Retain up to 10 separated acoustic attacks
  // across the entire clip, then refine the best rate and time match.
  function candidates(left, right) {
    const starts = []
    for (let p = 72; p < left.length - 172; p += 12) {
      let l = 0,
        r = 0
      for (let i = p - 12; i < p + 12; i++) {
        l += left[i] ** 2
        r += right[i] ** 2
      }
      starts.push({ p, channel: l > r ? left : right, power: Math.max(l, r) })
    }
    const chosen = []
    for (const attack of starts.sort((a, b) => b.power - a.power)) {
      if (attack.power < 1e-9) break
      if (chosen.every((a) => Math.abs(a.p - attack.p) > 132)) chosen.push(attack)
      if (chosen.length === 10) break
    }
    return chosen
  }

  function correlate(x, reference, around, width) {
    let score = 0,
      peak = around
    const ref = reference.data
    const end = Math.min(x.length - ref.length, around + width - 48)
    for (let k = Math.max(0, around - width - 48); k <= end; k++) {
      let dot = 0,
        power = 1e-15
      for (let j = 0; j < ref.length; j++) {
        const v = x[k + j]
        dot += ref[j] * v
        power += v * v
      }
      const c = dot / Math.sqrt(power)
      if (c > score) {
        score = c
        peak = k + 48
      }
    }
    return { score, peak }
  }

  function spectrum(read) {
    const n = fftSize,
      re = new Float64Array(n),
      im = new Float64Array(n)
    for (let i = 0, j = 0; i < n; i++) {
      re[j] = read(i) * (0.5 - 0.5 * Math.cos((tau * i) / (n - 1)))
      let bit = n >> 1
      while (j & bit) {
        j ^= bit
        bit >>= 1
      }
      j ^= bit
    }
    for (let step = 2; step <= n; step *= 2) {
      const half = step >> 1
      for (let j = 0; j < half; j++) {
        const angle = (-tau * j) / step,
          c = Math.cos(angle),
          s = Math.sin(angle)
        for (let a = j; a < n; a += step) {
          const b = a + half
          const r = re[b] * c - im[b] * s,
            q = re[b] * s + im[b] * c
          re[b] = re[a] - r
          im[b] = im[a] - q
          re[a] += r
          im[a] += q
        }
      }
    }
    return { re, im }
  }

  // Compute level difference and GCC-PHAT across the same template-weighted
  // spectral bins in both ears. The mask does not use the source position.
  function spatial(left, right, dry, peak, reference) {
    const begin = peak * 4 - 320
    const L = spectrum((i) => left[begin + i] || 0)
    const R = spectrum((i) => right[begin + i] || 0)
    const T = spectrum((i) => {
      const p = (reference.peak * 4 - 320 + i) * reference.speed,
        k = Math.floor(p)
      return k >= 0 && k + 1 < dry.length ? dry[k] + (dry[k + 1] - dry[k]) * (p - k) : 0
    })
    const lo = Math.ceil((bands[0] * fftSize) / sampleRate),
      hi = Math.floor((bands[1] * fftSize) / sampleRate)
    let cap = 1e-12
    for (let k = lo; k <= hi; k++) cap = Math.max(cap, T.re[k] ** 2 + T.im[k] ** 2)
    const correlation = new Float64Array(79)
    let eL = 0,
      eR = 0,
      mass = 0
    for (let k = lo; k <= hi; k++) {
      const q = T.re[k] ** 2 + T.im[k] ** 2
      const w = q / (q + 0.05 * cap)
      const l = L.re[k] ** 2 + L.im[k] ** 2,
        r = R.re[k] ** 2 + R.im[k] ** 2
      const normal = w / Math.sqrt(l * r + 1e-20)
      eL += l * w
      eR += r * w
      mass += w
      const re = (L.re[k] * R.re[k] + L.im[k] * R.im[k]) * normal
      const im = (L.im[k] * R.re[k] - L.re[k] * R.im[k]) * normal
      const omega = (tau * k) / fftSize
      for (let lag = -39; lag <= 39; lag++) {
        correlation[lag + 39] += re * Math.cos(omega * lag) - im * Math.sin(omega * lag)
      }
    }
    let best = 0
    for (let i = 1; i < correlation.length; i++) if (correlation[i] > correlation[best]) best = i
    const lag = best - 39,
      ild = db(eR) - db(eL)
    const label =
      Math.abs(ild) < 0.95 && Math.abs(lag) <= 3
        ? 'centre'
        : (Math.abs(ild) > 1.5 || lag === 0 ? ild : lag) > 0
          ? 'right'
          : 'left'
    return {
      label,
      ild: round(ild),
      itdUs: round((1e6 * lag) / sampleRate),
      gcc: round(correlation[best] / mass),
    }
  }

  function createDetector(dry) {
    const coarse = Array.from({ length: 45 }, (_, i) => template(dry, 0.67 + i * 0.015))
    return (L, R) => {
      const left = resample(L),
        right = resample(R)
      const attacks = candidates(left, right)
      let champion = { score: 0, peak: 0, reference: coarse[0] }
      for (const a of attacks)
        for (const ref of coarse) {
          const match = correlate(a.channel, ref, a.p, 64)
          if (match.score > champion.score) champion = { ...match, reference: ref }
        }
      const { speed } = champion.reference
      let combined = 0,
        peak = 0,
        reference = champion.reference
      for (let i = -8; i <= 8; i++) {
        const ref = template(dry, speed + i * 0.0015)
        const l = correlate(left, ref, champion.peak, 13)
        const r = correlate(right, ref, champion.peak, 13)
        const similarity = 0.65 * Math.max(l.score, r.score) + 0.35 * Math.min(l.score, r.score)
        if (similarity > combined) {
          combined = similarity
          reference = ref
          peak = l.score > r.score ? l.peak : r.peak
        }
      }
      let clips = 0,
        max = 0
      for (const signal of [L, R])
        for (const value of signal) {
          if (!Number.isFinite(value)) throw Error('Invalid PCM')
          max = Math.max(max, Math.abs(value))
          if (Math.abs(value) >= 1) clips++
        }
      const info = { score: round(combined), clips, peakDb: round(db(max ** 2)) }
      if (combined < threshold) return { ...info, label: 'absent' }
      const arrivalMs = (1000 * (peak - reference.peak)) / searchRate
      return {
        ...info,
        arrivalMs: round(arrivalMs),
        estimatedRate: round(reference.speed),
        ...spatial(L, R, dry, peak, reference),
      }
    }
  }

  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { rng } = await import('/src/core/math.ts')
  const { center } = await import('/src/core/maze.ts')
  const { SIZE } = await import('/src/config/balance.ts')
  const seed = 6921387,
    rad = Math.PI / 180
  const directions = rng(seed),
    mix = rng(4118021),
    order = rng(3191082)
  const environments = [
    ['open-3m', 3],
    ['open-9m', 9],
    ['lane-9m', 9],
    ['melee-3m', 3],
    ['melee-9m', 9],
    ['open-16m', 16],
    ['wall-9m', 9],
  ]
  const trials = []
  for (const [name, distance] of environments) {
    for (const base of [-148, -92, -32, 0, 32, 92, 148, 180, null, null, null, null]) {
      const angle =
        base === 0 || base === 180 ? base : base === null ? directions() * 360 : base + 12 * directions() - 6
      // Controls have a random listener orientation and their own interference.
      const eventTime = 0.25 + mix() * 0.31
      const action = (type, actor) => ({
        type,
        actor,
        time: eventTime + mix() * 0.34 - 0.145,
        bearing: mix() * 360 - 180,
        d: 0.95 + mix() * (name.startsWith('melee') ? 4.3 : 10),
      })
      const interference = [action('impact', 2), action('xp', 0)]
      if (name.startsWith('melee'))
        interference.push(action('hurt', 3), action('impact', 4), action('hurt', 5))
      trials.push({
        name,
        distance,
        angle,
        present: base !== null,
        eventTime,
        speed: 8 + mix() * 40,
        emitter: 1 + Math.floor(mix() * 7),
        interference,
        phase: Math.floor(mix() * 21),
        noiseSeed: Math.floor(mix() * 2147483647),
      })
    }
  }
  for (let i = trials.length - 1; i > 0; i--) {
    const j = Math.floor(order() * (i + 1))
    ;[trials[i], trials[j]] = [trials[j], trials[i]]
  }

  let detect
  async function render(t) {
    const graph = new OfflineAudioContext(2, 49920, sampleRate)
    const audio = new SoundEngine(),
      game = new GameSimulation(seed)
    const tile = Math.floor(SIZE / 2) * (SIZE + 1),
      origin = center(tile),
      player = game.actors[0]
    Object.assign(player, origin, { yaw: -t.angle * rad })
    const walls = game.maze.walls
    walls.fill(0)
    if (t.name.startsWith('wall') || t.name.startsWith('lane')) {
      for (let z = 1; z < SIZE - 1; z++) {
        const i = z * SIZE + Math.floor(SIZE / 2)
        walls[i - 1] = walls[i + 1] = 1
      }
    }
    if (t.name.startsWith('wall')) walls[tile + SIZE] = 1
    audio.ctx = graph
    audio.prepare(graph)
    for (let j = 0; j < 35 && (audio.layered.size < 2 || audio.accents.size < 5); j++) await new Promise((r) => setTimeout(r, 10))
    if (audio.layered.size !== 2 || audio.accents.size !== 5) throw Error('Local foley failed to load')
    // Fixed pre-mix template captured before the first scene is started.
    // Only this copy and the two final output channels enter the detector.
    if (!detect) detect = createDetector(audio.buffers.get('shot').getChannelData(0).slice())
    audio.start(game)
    const clock = { sampleRate, currentTime: 0 }
    for (const key of ['createBufferSource', 'createGain', 'createBiquadFilter', 'createPanner']) {
      clock[key] = graph[key].bind(graph)
    }
    audio.ctx = clock
    audio.random = rng(t.noiseSeed)
    game.tick = t.phase * 12
    const jobs = [...t.interference]
    if (t.present) jobs.push({ time: t.eventTime, type: 'shot', actor: t.emitter })
    for (let n = 0; n <= 4; n++) jobs.push({ time: n * 0.2, type: 'tick' })
    for (const task of jobs.sort((a, b) => a.time - b.time)) {
      clock.currentTime = task.time
      if (task.type === 'tick') {
        game.tick += 12
        audio.update(game)
      } else if (task.type === 'shot') {
        game.arrows.push({
          id: 1,
          owner: task.actor,
          age: 0,
          damage: 1,
          x: origin.x,
          z: origin.z + t.distance,
          y: 1.32,
          velocity: { x: 0, y: 0, z: -t.speed },
        })
        audio.play(
          { type: 'shot', actor: task.actor, x: origin.x, z: origin.z + t.distance, y: 1.32 },
          player,
        )
        game.arrows.length = 0
      } else {
        const playerCue = task.actor === 0
        const angle = (task.bearing - t.angle) * rad
        if (task.type === 'hurt') game.actors[task.actor].armor = 2
        audio.play(
          {
            type: task.type,
            actor: task.actor,
            x: origin.x + (playerCue ? 0 : Math.sin(angle) * task.d),
            z: origin.z + (playerCue ? 0 : Math.cos(angle) * task.d),
            y: 1.14,
            value: 1,
            armorLost: task.type === 'hurt' ? 1 : 0,
          },
          player,
        )
      }
    }
    const pcm = await graph.startRendering()
    return detect(pcm.getChannelData(0), pcm.getChannelData(1))
  }

  // All truth labels, including whether a shot existed, are read here only
  // after a frozen decision. Misses and timing errors stay in the denominator.
  function score(index, predicted) {
    const t = trials[index]
    const actual = t.present
      ? t.angle === 0 || t.angle === 180
        ? 'centre'
        : t.angle < 0
          ? 'left'
          : 'right'
      : 'absent'
    const detected = predicted.label !== 'absent'
    const travel = Math.hypot(t.distance, 1.32 - 1.84 * 0.84) / 343
    const error = t.present && detected ? round(predicted.arrivalMs - (t.eventTime + travel) * 1000) : null
    const timed = error !== null && Math.abs(error) <= maxTimingError
    return {
      index,
      name: t.name,
      angle: t.present ? round(t.angle) : null,
      rawSpeed: t.present ? round(t.speed) : null,
      actual,
      present: t.present,
      predicted: predicted.label,
      detected,
      arrivalErrorMs: error,
      timed,
      correct: t.present ? timed && actual === predicted.label : !detected,
      ...predicted,
    }
  }

  function report(rows) {
    const positives = rows.filter((x) => x.present)
    const negatives = rows.filter((x) => !x.present)
    return {
      trials: rows.length,
      present: positives.length,
      detected: positives.filter((x) => x.detected).length,
      timeMatched: positives.filter((x) => x.timed).length,
      correctTimeAndSide: positives.filter((x) => x.correct).length,
      controls: negatives.length,
      falseAlarms: negatives.filter((x) => x.detected).length,
      negativesCorrect: negatives.filter((x) => x.correct).length,
    }
  }

  const rows = Array(trials.length)
  let busy = false,
    failed = false
  function result() {
    const records = rows.filter(Boolean)
    return {
      design: {
        protocol:
          'Dry-template detection in final stereo PCM. No source stems or truth at detection time. Not a human listening test.',
        seed,
        interferenceSeed: 4118021,
        orderSeed: 3191082,
        sampleRate,
        clipSeconds: 1.04,
        classes: 'left/centre/right/absent; front and rear share centre',
        detector:
          '12kHz coarse normalized correlation + fine resampling, template weighted stereo ILD and GCC-PHAT at 48kHz',
        threshold,
        bands,
        maxTimingErrorMs: maxTimingError,
        endpoint:
          'correctTimeAndSide counts correct timed and directional hits over ALL present trials; falseAlarms measures target-free controls.',
      },
      summary: {
        total: report(records),
        conditions: Object.fromEntries(
          environments.map(([name]) => [name, report(records.filter((x) => x.name === name))]),
        ),
        clips: records.reduce((n, r) => n + r.clips, 0),
        peakDb: records.length ? Math.max(...records.map((r) => r.peakDb)) : null,
      },
      scored: records,
    }
  }
  async function run(request = 2, start = rows.findIndex((r) => !r)) {
    if (busy || failed) return { error: busy ? 'busy' : 'stopped after failure' }
    if (start === -1) return { done: true, completed: rows.length }
    if (!Number.isInteger(start) || start < 0 || start >= rows.length) throw Error('Invalid index')
    const count = Math.min(4, Math.max(1, Math.floor(Number(request) || 1)))
    busy = true
    let n = 0,
      error
    const t0 = performance.now()
    try {
      for (let i = start; i < Math.min(rows.length, start + count); i++) {
        if (n && performance.now() - t0 > 530) break
        if (rows[i]) continue
        let timer
        try {
          const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('trial exceeded 1200ms')), 1200)
          })
          rows[i] = score(i, await Promise.race([render(trials[i]), timeout]))
          n++
        } finally {
          clearTimeout(timer)
        }
      }
    } catch (e) {
      failed = true
      error = String(e)
    } finally {
      busy = false
    }
    const completed = rows.filter(Boolean).length
    return {
      done: completed === rows.length,
      completed,
      batch: n,
      next: rows.findIndex((x) => !x),
      ms: Math.round(performance.now() - t0),
      error,
    }
  }
  window.__stringTrials = { run, result }
  return { ready: true, trials: trials.length, autoStarted: false }
})()
