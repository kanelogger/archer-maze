;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { rng } = await import('/src/core/math.ts')
  const { cell, center } = await import('/src/core/maze.ts')
  const { SIZE, VISION, CELL } = await import('/src/config/balance.ts')
  const seed = 836155
  const random = rng(seed)
  const rate = 48000
  const stride = 48000 // integer multiples of the 128 sample render quantum
  const rad = Math.PI / 180
  const probes = []
  for (const type of ['shot', 'impact', 'hurt']) {
    for (const angle of [-145, -105, -60, -25, 0, 25, 60, 105, 145, 180]) {
      const yaw = random() * 360
      probes.push({ type, angle, yaw, range: 5, blocked: false })
    }
  }
  for (let i = probes.length - 1; i > 0; i--) {
    const index = Math.floor(random() * (i + 1))
    ;[probes[i], probes[index]] = [probes[index], probes[i]]
  }
  const nDirections = probes.length
  for (const [range, blocked] of [
    [2, false],
    [8, false],
    [15, false],
    [VISION + 1, false],
    [8, true],
  ]) {
    probes.push({ type: 'shot', angle: 0, yaw: 0, range, blocked })
  }

  // Standalone scene and output. Do not modify the game, microphone or sound card.
  const test = new GameSimulation(seed)
  const listener = test.actors[0]
  const here = Math.floor(SIZE / 2) * (SIZE + 1)
  Object.assign(listener, center(here))
  const ctx = new OfflineAudioContext(2, stride * (probes.length + 1), rate)
  const engine = new SoundEngine()
  engine.ctx = ctx
  engine.prepare(ctx)
  for (let i = 0; i < 200 && (engine.layered.size < 2 || engine.accents.size < 5); i++) await new Promise((r) => setTimeout(r, 10))
  engine.start(test)
  const wind = engine.room.air.level.gain
  wind.cancelScheduledValues(0)
  wind.setValueAtTime(0, 0)
  // Keep the actual HRTF, wall filtering, wet return, compressor and limiter.
  // Hold source timbre fixed so distance and side are the only variables.
  engine.random = () => 0.5
  const appointments = probes.map((probe, i) =>
    ctx.suspend(((i + 1) * stride) / rate).then(async () => {
      try {
        test.maze.walls.fill(0)
        listener.yaw = probe.yaw * rad
        const direction = listener.yaw + probe.angle * rad
        const event = {
          type: probe.type,
          actor: 1,
          x: listener.x + probe.range * Math.sin(direction),
          y: listener.height * 0.84,
          z: listener.z + probe.range * Math.cos(direction),
          value: 1,
          armorLost: probe.type === 'hurt' ? 1 : 0,
        }
        test.actors[1].armor = probe.type === 'hurt' ? 2 : 0
        if (probe.blocked) test.maze.walls[here + SIZE] = 1
        engine.play(event, listener)
      } finally {
        await ctx.resume()
      }
    }),
  )
  const pcm = await ctx.startRendering()
  await Promise.all(appointments)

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
  const analyses = probes.map((_, i) => {
    const start = (i + 1) * stride
    return classify(
      ...[0, 1].map((c) => pcm.getChannelData(c).subarray(start, start + Math.round(0.35 * rate))),
    )
  })
  const scored = probes.slice(0, nDirections).map((p, i) => {
    const expected = p.angle === 180 || p.angle === 0 ? 'centre' : p.angle > 0 ? 'right' : 'left'
    const a = analyses[i]
    return {
      type: p.type,
      yaw: round(p.yaw),
      azimuth: p.angle,
      expected,
      ...a,
      correct: expected === a.label,
    }
  })
  const lateral = scored.filter((r) => r.expected !== 'centre')
  const controls = probes.slice(nDirections).map((p, i) => ({ ...p, ...analyses[i + nDirections] }))
  const clear = controls[1],
    blocked = controls[4]
  const summary = {
    protocol:
      'offline stereo PCM, blind left/centre/right, not a human listening test or a front/rear classifier',
    seed,
    sampleRate: rate,
    spatializer: 'PannerNode HRTF, equalpower for blocked paths',
    foley: [...engine.layered], accentsLoaded: [...engine.accents],
    directions: scored.length,
    correct: scored.filter((p) => p.correct).length,
    lateral: lateral.length,
    lateralCorrect: lateral.filter((p) => p.correct).length,
    itdSignCorrect: lateral.filter((p) => Math.sign(p.azimuth) === Math.sign(p.itdUs)).length,
    ildSignCorrect: lateral.filter((p) => Math.sign(p.azimuth) === Math.sign(p.ild)).length,
    clips: analyses.reduce((s, a) => s + a.clip, 0),
    peakDb: Math.max(...analyses.map((a) => a.peak)),
    blockedDeltaDb: round(blocked.rms - clear.rms),
    blockedHighFrequencyDeltaDb: round(blocked.deltaPower - clear.deltaPower),
    rangeRmsDb: controls.slice(0, 4).map((c) => [c.range, c.rms]),
    outsideSilent: controls[3].label === 'silent',
    mismatches: scored.filter((p) => !p.correct).map((p) => [p.type, p.azimuth, p.label, p.ild, p.itdUs]),
  }
  window.__tankSpatial = { summary, scored, controls }
  return summary
})()
