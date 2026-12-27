// Run on the local development page in ego-lite via page.evaluate(source).
// Counts scheduled bows and measures the final channels. No microphone input.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { SIZE } = await import('/src/config/balance.ts')
  const { center } = await import('/src/core/maze.ts')
  const rows = []
  for (const [test, offsets] of [
    ['left', [-3]],
    ['right', [3]],
    ['opposed', [-3, 3]],
    ['same side', [-3, -4]],
    ['turn opposed', [-2, 2]],
    ['turn same side', [-2, -3]],
    ['walls', [-9, 9]],
  ]) {
    const graph = new OfflineAudioContext(2, 24000, 48000)
    const audio = new SoundEngine()
    const game = new GameSimulation(901)
    const tile = Math.floor(SIZE / 2) * (SIZE + 1)
    const listener = Object.assign(game.actors[0], center(tile), { yaw: 0 })
    game.maze.walls.fill(0)
    if (test === 'walls') game.maze.walls[tile - 1] = game.maze.walls[tile + 1] = 1
    audio.ctx = graph
    audio.prepare(graph)
    for (let i = 0; i < 80 && (audio.layered.size < 2 || audio.accents.size < 5); i++)
      await new Promise((r) => setTimeout(r, 10))
    if (audio.layered.size !== 2 || audio.accents.size !== 5) throw Error('missing local audio')
    audio.start(game)
    const before = audio.voices.size
    offsets.forEach((dx, i) => {
      if (i && test.startsWith('turn ')) listener.yaw = Math.PI
      const shot = { actor: i + 1, type: 'shot', x: listener.x + dx, z: listener.z, y: 1.32 }
      game.arrows.push({ ...shot, owner: shot.actor, age: 0, velocity: { x: 0, y: 0, z: 48 } })
      audio.play(shot, listener)
    })
    const launched = audio.voices.size - before
    const direct = audio.volley.map((v) => [v.actor, v.x, v.voice.level.gain.value])
    const pcm = await graph.startRendering()
    let peak = 0
    const channels = [0, 1].map((channel) => {
      const data = pcm.getChannelData(channel)
      let power = 0
      for (const v of data) {
        peak = Math.max(peak, Math.abs(v))
        power += v * v
      }
      return Math.round(1000 * Math.log10(power / data.length)) / 100
    })
    rows.push({ test, launched, direct, channels, peakDb: Math.round(2000 * Math.log10(peak)) / 100 })
  }
  return rows
})()
