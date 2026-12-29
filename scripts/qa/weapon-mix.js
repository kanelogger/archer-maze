// Evaluate this expression on the local Vite title page. Each trial uses
// the real room, wind, limiter and decoded contacts, with no live playback.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { center } = await import('/src/core/maze.ts')
  const { SIZE, FULL_SPEED, MATCH_TIME, STEP } = await import('/src/config/balance.ts')
  const db = (power) => Math.round(100 * Math.log10(Math.max(1e-16, power))) / 10
  const cases = ['blade-left', 'blade-right', 'impact-left', 'impact-right', 'boot-left', 'boot-right', 'hit', 'break', 'crowd', 'chain', 'clutch', 'escapement', 'narrowWin']

  async function render(rate, name) {
    const graph = new OfflineAudioContext(2, Math.round(rate * (name === 'narrowWin' ? 1.15 : 0.55)), rate)
    const sound = new SoundEngine()
    const game = new GameSimulation(89, false, 'assassin')
    const tile = Math.floor(SIZE / 2) * (SIZE + 1)
    const { x, z } = center(tile)
    const ear = Object.assign(game.actors[0], { x, z, yaw: 0 })
    game.maze.walls.fill(0)
    game.maze.walls[tile + 1] = game.maze.walls[tile - 1] = 1
    sound.ctx = graph
    sound.prepare(graph)
    for (let i = 0; i < 80 && !sound.foleyReady; i++) {
      await new Promise((r) => setTimeout(r, 10))
    }
    if (!sound.foleyReady) throw Error('Missing foley')
    // Neither a loud wind bed nor a fortunate random first step should
    // conceal a quiet recording. Compare every decoded sole before panning.
    if (name === 'boot-left') {
      const levels = ['step', 'grit', 'tread', 'scuff'].map((cue) => {
        const pcm = sound.buffers.get(cue).getChannelData(0)
        return db(pcm.reduce((power, value) => power + value * value, 0) / pcm.length)
      })
      if (Math.max(...levels) - Math.min(...levels) > 6 || Math.min(...levels) < -40)
        throw Error('Footstep spread at ' + rate + ': ' + levels.join(', '))
    }
    sound.start(game)
    const side = name.endsWith('left') ? -1 : 1
    const swing = { type: 'slash', actor: 0, x, z, side }
    const hurt = { type: 'hurt', actor: 1, source: 0, x, z: z + 1.3, value: 2 }
    const hit = { x: x + side * ear.radius, y: 1.3, z }
    const damage = { type: 'hurt', actor: 0, source: 3, x, z, value: 1, hit }
    if (name === 'chain' || name === 'clutch') {
      ear.hp = name === 'clutch' ? 1 : 5
      game.tick = 600
      const kill = { type: 'kill', actor: 1, source: 0, x, z: z + 1.3 }
      if (name === 'chain') game.history.update(500, game.actors, [kill])
      game.events.push(swing, { ...hurt, lethal: true }, kill)
      game.history.update(game.tick, game.actors, game.events)
      sound.update(game)
    } else if (name === 'escapement' || name === 'narrowWin') {
      game.tick = Math.round((MATCH_TIME - (name === 'escapement' ? 3 : 0)) / STEP)
      ear.xp += 2
      sound.update(game)
      if (name === 'narrowWin') sound.end(true)
    } else if (name.startsWith('boot')) sound.footfall(ear, 1, sound.room, undefined, side === 1)
    else game.events.push(name.startsWith('impact') ? damage : swing)
    if (name === 'hit') game.events.push(hurt)
    if (name === 'crowd') {
      // A simultaneous bot-on-bot fracture must not mask the player's own.
      game.events.push({ ...hurt, actor: 5, source: 6, armorLost: 1, armorBroken: true })
    }
    if (name === 'break' || name === 'crowd') {
      game.events.push({ ...hurt, armorLost: 1, armorBroken: true })
    }
    if (name === 'crowd') {
      game.events.push(
        damage,
        { type: 'shot', actor: 2, x: x - 1.5, y: 1.3, z, shotSpeed: FULL_SPEED },
        { type: 'shot', actor: 3, x: x + 1.5, y: 1.3, z, shotSpeed: FULL_SPEED },
        { type: 'impact', actor: 4, x: x + 2, y: 1.5, z },
        { type: 'xp', actor: 0, x, z, value: 4 },
        { type: 'kill', actor: 1, x, z: z + 1.3, source: 0 },
      )
    }
    for (const event of game.events) sound.play(event, ear)
    const voices = sound.voices.size
    const pcm = await graph.startRendering()
    sound.room?.branches.dispose()
    const left = pcm.getChannelData(0), right = pcm.getChannelData(1)
    let peak = 0, clips = 0
    for (const channel of [left, right]) {
      for (const sample of channel) {
        if (!Number.isFinite(sample)) throw Error('Invalid PCM')
        peak = Math.max(peak, Math.abs(sample))
        if (Math.abs(sample) >= 1) clips++
      }
    }
    const at = (ms) => Math.round(ms * rate / 1000)
    const energy = (channel, a, b) => channel.subarray(at(a), at(b)).reduce((sum, v) => sum + v * v, 0)
    const rightMinusLeft = (a, b) => db(energy(right, a, b) / energy(left, a, b))
    return {
      name, rate, voices, clips,
      peakDb: db(peak ** 2),
      rmsDb: db((energy(left, 0, 240) + energy(right, 0, 240)) / (2 * at(240))),
      earlyRightDb: rightMinusLeft(8, 52),
      lateRightDb: rightMinusLeft(94, 138),
    }
  }

  const rows = []
  for (const rate of [44100, 48000]) {
    const tests = {}
    for (const name of cases) {
      const trial = await render(rate, name)
      tests[name] = trial
      rows.push(trial)
      const boot = name.startsWith('boot')
      if (trial.clips || trial.peakDb > -2 || trial.rmsDb < (boot || name === 'escapement' ? -55 : -45))
        throw Error('Mix level: ' + JSON.stringify(trial))
      if (name.endsWith('left') || name.endsWith('right')) {
        const hand = name.endsWith('left') ? -1 : 1
        if (trial.earlyRightDb * hand < (boot ? 0.8 : 2)) throw Error('Attack direction: ' + JSON.stringify(trial))
        if (name.startsWith('blade') && trial.lateRightDb * hand > -1.5)
          throw Error('Missing crossover: ' + JSON.stringify(trial))
      }
    }
    const miss = Math.max(tests['blade-left'].rmsDb, tests['blade-right'].rmsDb)
    if (Math.min(tests.hit.rmsDb, tests.break.rmsDb) < miss + 0.75)
      throw Error('Masked contact: ' + JSON.stringify(tests))
    if (tests.crowd.voices !== 11) throw Error('Missing crowd sources: ' + JSON.stringify(tests.crowd))
  }
  return rows
})()
