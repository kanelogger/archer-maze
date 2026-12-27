// Evaluate once on a local dev title page. Independent offline graphs, no
// microphone, live game, playback, suspend queue or browser-wide clock changes.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { center } = await import('/src/core/maze.ts')
  const { rng } = await import('/src/core/math.ts')
  const { SIZE, FULL_SPEED, STEP } = await import('/src/config/balance.ts')
  const rate = 48000,
    emit = 0.064
  const round = (x) => Math.round(1000 * x) / 1000
  const db = (x) => 10 * Math.log10(Math.max(1e-16, x))
  const broadWindows = [
    [0.03, 0.105],
    [0.29, 0.4],
    [0.64, 0.8],
  ]
  const bowWindows = [
    [0.025, 0.05],
    [0.075, 0.156],
  ]
  const rows = []
  const controls = {}
  const differences = {}
  function direction(t, motion) {
    if (motion === 'fixed') return 0
    if (motion === 'reversed') return Math.PI
    if (motion === 'flick') return t < 2 ? 0 : Math.PI
    const outbound = Math.min(1, Math.max(0, (t - 7) / 6))
    const back = motion === 'return' ? Math.min(1, Math.max(0, (t - 26) / 6)) : 0
    return Math.PI * (outbound - back)
  }
  function measure([L, R], [start, end]) {
    let left = 0,
      right = 0
    const from = Math.round((emit + start) * rate),
      to = Math.round((emit + end) * rate)
    for (let i = from; i < to; i++) {
      left += L[i] ** 2
      right += R[i] ** 2
    }
    return {
      leftDb: round(db(left / (to - from))),
      rightDb: round(db(right / (to - from))),
      rightMinusLeftDb: round(db(right) - db(left)),
    }
  }
  async function render(name, motion, kind, control) {
    const graph = new OfflineAudioContext(2, rate, rate)
    const game = new GameSimulation(3172742380),
      sound = new SoundEngine()
    const tile = Math.floor(SIZE / 2) * (SIZE + 1)
    const ear = Object.assign(game.actors[0], center(tile), { yaw: direction(0, motion) })
    const hidden = kind === 'wall' || kind === 'mirrorWall'
    const side = kind === 'mirrorWall' ? -1 : 1
    game.maze.walls.fill(0)
    // The masked sound originates in an open diagonal tile. An intermediate
    // side wall blocks the segment, including in the left/right mirror case.
    if (hidden) game.maze.walls[tile + side] = 1
    if (kind === 'lane') {
      game.maze.walls[tile - 1] = game.maze.walls[tile + 1] = 1
    }
    sound.ctx = graph
    sound.prepare(graph)
    for (let n = 0; n < 60 && (sound.layered.size < 2 || sound.accents.size < 5); n++)
      await new Promise((r) => setTimeout(r, 10))
    if (sound.layered.size !== 2 || sound.accents.size !== 5) throw Error('Missing local foley')
    sound.start(game)
    const air = sound.room.air.level.gain
    // A single sustained broadband excitation keeps the spectrum comparable
    // across all three windows. Separately run the real, unmodified release.
    if (kind !== 'bow') {
      const probe = graph.createBuffer(1, rate, rate)
      const data = probe.getChannelData(0),
        noise = rng(78512)
      for (let i = 0; i < data.length; i++) {
        const edge = Math.min(1, i / 240, (data.length - 1 - i) / 240)
        data[i] = (noise() - 0.5) * 0.12 * edge
      }
      sound.buffers.set('shot', probe)
      sound.bows[0] = probe
    }
    const clock = { sampleRate: rate, currentTime: emit }
    for (const method of ['createBufferSource', 'createGain', 'createBiquadFilter', 'createPanner'])
      clock[method] = graph[method].bind(graph)
    sound.ctx = clock
    sound.random = () => 0.5
    const actor = kind === 'self' ? 0 : 1
    const dx = !actor ? 0 : hidden ? side * 4 : kind === 'lane' ? 1.5 : 3
    const shot = { type: 'shot', actor, x: ear.x + dx, z: ear.z + (hidden ? 3 : 0), y: 1.32 }
    const before = sound.voices.size
    game.arrows.push({ owner: actor, velocity: { x: 0, y: 0, z: FULL_SPEED }, age: 0 })
    sound.play(shot, ear)
    game.arrows.length = 0
    if (sound.voices.size !== before + 1) throw Error('Single source not scheduled')
    for (let tick = 1; tick <= 54; tick++) {
      clock.currentTime = emit + tick * STEP
      game.tick = tick
      ear.yaw = direction(tick, motion)
      sound.update(game)
    }
    // update() also schedules gusts. Isolate the emitter after the last tick.
    air.cancelScheduledValues(0)
    air.setValueAtTime(0, 0)
    const mix = await graph.startRendering()
    const channels = [mix.getChannelData(0), mix.getChannelData(1)]
    let peak = 0,
      difference = 0,
      clips = 0
    for (let channel = 0; channel < 2; channel++) {
      const data = channels[channel]
      for (let i = 0; i < data.length; i++) {
        if (!Number.isFinite(data[i])) throw Error('Invalid output')
        peak = Math.max(peak, Math.abs(data[i]))
        if (Math.abs(data[i]) >= 1) clips++
        if (control) difference = Math.max(difference, Math.abs(data[i] - controls[control][channel][i]))
      }
    }
    if (control) differences[name + 'Vs' + control] = difference
    if (name === 'wallFixed' || name === 'selfFixed') controls[name] = channels
    rows.push({
      name,
      motion,
      kind,
      peakDb: round(db(peak ** 2)),
      clips,
      windows: (kind === 'bow' ? bowWindows : broadWindows).map((w) => measure(channels, w)),
    })
  }
  await render('staticRight', 'fixed', 'open')
  await render('staticLeft', 'reversed', 'open')
  await render('turn', 'turn', 'open')
  await render('turnBack', 'return', 'open')
  await render('laneBack', 'return', 'lane')
  await render('wallFixed', 'fixed', 'wall')
  await render('wallTurn', 'return', 'wall', 'wallFixed')
  await render('oppositeWallTurn', 'return', 'mirrorWall', 'wallFixed')
  await render('selfFixed', 'fixed', 'self')
  await render('selfTurn', 'return', 'self', 'selfFixed')
  await render('bowFixed', 'fixed', 'bow')
  await render('bowFlick', 'flick', 'bow')
  return {
    design: {
      rate,
      step: STEP,
      broadWindows,
      bowWindows,
      emit,
      protocol:
        'One fixed source per graph. Real HRTF, room and limiter, wind muted. Positive dB favours right.',
      turns: 'Yaw 0 to pi over ticks 7–13, return over ticks 26–32. Real full bow flicks at tick 2.',
      limitation: 'PCM energy contrasts, not human hearing or front/rear classification.',
    },
    differences,
    clips: rows.reduce((n, r) => n + r.clips, 0),
    rows,
  }
})()
