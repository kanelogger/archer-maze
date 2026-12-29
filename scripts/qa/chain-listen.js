// Evaluate on the local Vite title page. This renders silently. The returned
// object has one row per section. Read window.__chainWav for the base64 WAV,
// or set an <audio> src to 'data:audio/wav;base64,' + window.__chainWav.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { center } = await import('/src/core/maze.ts')
  const { FULL_SPEED, SIZE, STEP } = await import('/src/config/balance.ts')
  const rate = 48000
  const graph = new OfflineAudioContext(2, rate * 8, rate)
  const sound = new SoundEngine()
  const game = new GameSimulation(89, false, 'assassin')
  const tile = Math.floor(SIZE / 2) * (SIZE + 1)
  const { x, z } = center(tile)
  const ear = Object.assign(game.actors[0], { x, z, yaw: 0 })
  game.maze.walls.fill(0)
  sound.ctx = graph
  sound.prepare(graph)
  for (let i = 0; i < 200 && !sound.foleyReady; i++) await new Promise((r) => setTimeout(r, 10))
  if (!sound.foleyReady) throw Error('Missing blade or contact recording')
  sound.start(game)
  const sections = [
    ['open misses', 0], ['near left wall', 1.5], ['occluded bow', 3],
    ['direct bow', 3.75], ['plate and fracture', 4.5], ['first kill', 5.5], ['chain', 6.5],
  ]
  let maxVoices = 0, swings = 0
  const markerStarts = []
  // Only the encounter is scripted. Every cue runs through the production
  // engine with the same wind bed, impulse, HRTF and limiter for eight seconds.
  function step(frame) {
    game.tick = frame
    game.events.length = 0
    const t = frame * STEP
    const events = game.events
    ear.x = t >= 1.5 && t < 3 ? x - 1.45 : x
    game.maze.walls[tile - 1] = Number(t >= 1.5)
    game.maze.walls[tile + 1] = Number(t >= 3 && t < 3.75 || t >= 4.5)
    if (t === 3 || t === 3.75) {
      events.push({ type: 'shot', actor: 3, x: x + 4.5, z, y: 1.3, shotSpeed: FULL_SPEED })
    } else if (frame % 15 === 0 && (t < 3 || t >= 4.5 && t < 7.25)) {
      const side = swings++ % 2 ? -1 : 1
      events.push({ type: 'slash', actor: 0, x: ear.x, z, yaw: 0, side })
      if (t >= 4.5 && t !== 5.25 && t !== 6.25) {
        // suspend() rounds to an audio quantum. Use the rendered sample
        // clock, not the requested wall time, when comparing attacks.
        markerStarts.push(Math.round(graph.currentTime * rate))
        const actor = t < 6.5 ? 1 : 2
        const target = { actor, source: 0, x: x + (actor === 1 ? -0.45 : 0.65), z: z + 1.6 }
        const lethal = t === 6 || t === 7
        events.push({
          ...target, type: 'hurt', value: 2, lethal,
          armorLost: t === 4.5 ? 2 : t === 4.75 ? 1 : 0, armorBroken: t === 4.75,
        })
        if (lethal) events.push({ type: 'kill', ...target })
      }
    }
    game.history.update(frame, game.actors, events)
    sound.update(game)
    for (const event of events) sound.play(event, ear)
    maxVoices = Math.max(maxVoices, sound.voices.size)
  }
  // OfflineAudioContext.currentTime is read-only. Advance the actual audio
  // clock at simulation boundaries so cooldowns and room automation stay live.
  step(0)
  const stops = Array.from({ length: 8 / STEP - 1 }, (_, i) => graph.suspend((i + 1) * STEP))
  const rendering = graph.startRendering()
  let pcm
  try {
    for (let i = 0; i < stops.length; i++) {
      await stops[i]
      step(i + 1)
      await graph.resume()
    }
    pcm = await rendering
  } finally {
    sound.room.branches.dispose()
  }
  const channels = [pcm.getChannelData(0), pcm.getChannelData(1)]
  // After limiter lookahead, before the blade makes physical contact.
  // Downmix here so changing ears cannot hide a repeated hit marker.
  const markerCorrelation = markerStarts.slice(1).map((start, i) => {
    let aa = 0, ab = 0, bb = 0
    for (let j = rate * 0.007; j < rate * 0.022; j++) {
      const prior = markerStarts[i] + j
      const a = channels[0][prior] + channels[1][prior]
      const b = channels[0][start + j] + channels[1][start + j]
      aa += a * a
      bb += b * b
      ab += a * b
    }
    return +(ab / Math.sqrt(aa * bb)).toFixed(3)
  })
  if (markerCorrelation.length !== 8 || markerCorrelation.some((v) => !Number.isFinite(v) || Math.abs(v) > 0.5))
    throw Error('Missing or repeated melee marker: ' + markerCorrelation.join(', '))
  const db = (amplitude) => +(20 * Math.log10(Math.max(1e-8, amplitude))).toFixed(2)
  const rows = sections.map(([name, start], index) => {
    const end = sections[index + 1]?.[1] ?? 8
    let sum = 0, peak = 0
    for (const channel of channels) {
      for (const value of channel.subarray(start * rate, end * rate)) {
        sum += value * value
        peak = Math.max(peak, Math.abs(value))
      }
    }
    if (!Number.isFinite(sum) || !sum || peak >= 1) throw Error('Invalid mix in ' + name)
    return { name, start, peakDb: db(peak), rmsDb: db(Math.sqrt(sum / (2 * rate * (end - start)))) }
  })
  if (game.history.bestChain !== 2 || sound.stats().occluded < 1 || rows[2].rmsDb >= rows[3].rmsDb)
    throw Error('Missing chained defeat or occlusion contrast')
  const bytes = new Uint8Array(44 + pcm.length * 4)
  const wav = new DataView(bytes.buffer)
  const tag = (offset, name) => bytes.set(new TextEncoder().encode(name), offset)
  tag(0, 'RIFF')
  wav.setUint32(4, bytes.length - 8, true)
  tag(8, 'WAVEfmt ')
  wav.setUint32(16, 16, true)
  wav.setUint16(20, 1, true)
  wav.setUint16(22, 2, true)
  wav.setUint32(24, rate, true)
  wav.setUint32(28, rate * 4, true)
  wav.setUint16(32, 4, true)
  wav.setUint16(34, 16, true)
  tag(36, 'data')
  wav.setUint32(40, bytes.length - 44, true)
  for (let i = 0; i < pcm.length; i++) {
    for (let side = 0; side < 2; side++)
      wav.setInt16(44 + i * 4 + 2 * side, Math.round(channels[side][i] * 32767), true)
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384))
  window.__chainWav = btoa(binary)
  return { rate, swings, maxVoices, rows, markerCorrelation, base64Length: window.__chainWav.length }
})()
