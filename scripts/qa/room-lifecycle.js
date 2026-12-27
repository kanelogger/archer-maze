// Run in ego-lite after a click on the title guide. Exercise a second, silent,
// real-time output graph without acquiring a microphone or changing volume.
;(async () => {
  if (!navigator.userActivation.hasBeenActive) throw Error('Open the guide before running this probe')
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { SIZE } = await import('/src/config/balance.ts')
  const { center } = await import('/src/core/maze.ts')
  const g = new GameSimulation(7)
  const tile = 9 * SIZE + 9
  const ear = Object.assign(g.actors[0], center(tile), { yaw: 0 })
  g.maze.walls.fill(0)
  g.maze.walls[tile - 1] = g.maze.walls[tile + 1] = 1
  const ctx = new AudioContext()
  const stats = { created: 0, disconnected: 0, peak: 0 }
  const delay = ctx.createDelay.bind(ctx)
  ctx.createDelay = (...args) => {
    const node = delay(...args)
    const unplug = node.disconnect.bind(node)
    let live = true
    stats.created++
    stats.peak = Math.max(stats.peak, stats.created - stats.disconnected)
    node.disconnect = (...args) => {
      const result = unplug(...args)
      if (live && !args.length) {
        stats.disconnected++
        live = false
      }
      return result
    }
    return node
  }
  const audio = new SoundEngine()
  try {
    await ctx.resume()
    audio.ctx = ctx
    audio.prepare(ctx)
    audio.meter.disconnect()
    const silent = ctx.createGain()
    silent.gain.value = 0
    audio.meter.connect(silent).connect(ctx.destination)
    audio.start(g)
    const start = ctx.currentTime
    const until = async (t) => {
      while (ctx.currentTime < t) {
        if (ctx.state !== 'running' || performance.now() - began > 22000)
          throw Error('Audio clock interrupted')
        await new Promise(requestAnimationFrame)
      }
    }
    const began = performance.now()
    for (let i = 0; i < 100; i++) {
      const who = i % 2
      audio.play({ type: 'shot', actor: who, x: ear.x, z: ear.z + who * 3 }, ear)
      await until(ctx.currentTime + 0.076)
    }
    const active = { ...stats }
    await until(ctx.currentTime + 1.75)
    const idle = { ...stats }
    audio.play({ type: 'shot', actor: 1, x: ear.x, z: ear.z + 3 }, ear)
    audio.stop()
    audio.start(g)
    audio.play({ type: 'shot', actor: 0, x: ear.x, z: ear.z }, ear)
    await until(ctx.currentTime + 0.12)
    const restarted = { ...stats }
    audio.stop()
    await until(ctx.currentTime + 0.15)
    const closed = { ...stats }
    const report = { rate: ctx.sampleRate, elapsed: ctx.currentTime - start, active, idle, restarted, closed }
    if (
      idle.created !== 200 ||
      idle.disconnected !== 200 ||
      restarted.created <= restarted.disconnected ||
      closed.disconnected !== closed.created
    )
      throw Error(JSON.stringify(report))
    return report
  } finally {
    audio.dispose()
  }
})()
