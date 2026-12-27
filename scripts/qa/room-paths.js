// Evaluate once in a local development tab. A low-level impulse replaces the
// release sample in each isolated offline graph. Compare the full output with
// and without the two wall taps, keeping the same direct and diffuse paths.
;(async () => {
  const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
  const { GameSimulation } = await import('/src/core/GameSimulation.ts')
  const { center } = await import('/src/core/maze.ts')
  const { CELL, SIZE } = await import('/src/config/balance.ts')
  const rate = 48000, stride = 30720
  const round = x => Math.round(x * 1000) / 1000
  const db = x => round(10 * Math.log10(Math.max(1e-16, x)))
  const scenarios = [
    ['plaza', 0, 0],
    ['lane', 0, 0],
    ['wallLeft', -1.25, 0],
    ['wallRight', 1.25, 0],
    ['turnAround', -1.25, Math.PI],
    ['nearOpponent', -1.25, 0, 0, 3],
    ['distantOpponent', 0, 0, 0, 12],
    ['behindLeft', 0, 0, -9, 0],
    ['behindRight', 0, 0, 9, 0],
  ]
  const records = []
  let hidden
  let hiddenDifference = 0

  // Use two fresh graphs at exactly the same sample time. Two successive
  // pulses through one compressor have different initial envelope histories,
  // producing a false difference even with the wall sends disabled.
  async function render(name, halfWidth, offset, yaw, dx, dz, reflect) {
    const graph = new OfflineAudioContext(2, stride, rate)
    const sound = new SoundEngine(), game = new GameSimulation(901)
    const mid = Math.floor(SIZE / 2)
    const ear = Object.assign(game.actors[0], center(mid * (SIZE + 1)), { yaw })
    ear.x += offset
    const walls = game.maze.walls
    // Three cells wide under the open sky or one cell between parallel walls.
    for (let z = 0; z < SIZE; z++) {
      for (let x = 0; x < SIZE; x++) {
        walls[z * SIZE + x] = Number(Math.abs(x - mid) * CELL > halfWidth ||
          (name === 'plaza' && Math.abs(z - mid) > 1))
      }
    }
    sound.ctx = graph
    sound.prepare(graph)
    for (let i = 0; i < 60 && (sound.layered.size < 2 || sound.accents.size < 5); i++) {
      await new Promise(r => setTimeout(r, 10))
    }
    if (sound.layered.size !== 2 || sound.accents.size !== 5) throw Error('Missing local foley')
    sound.start(game)
    const air = sound.room.air.level.gain
    air.cancelScheduledValues(0)
    air.setValueAtTime(0, 0)
    const pulse = graph.createBuffer(1, 8000, rate)
    pulse.getChannelData(0)[64] = 0.04
    sound.bows[0] = pulse
    sound.buffers.set('shot', pulse)
    sound.random = () => 0.5
    const clock = { currentTime: 0.032, sampleRate: rate }
    for (const method of ['createBufferSource', 'createGain', 'createBiquadFilter', 'createPanner']) {
      clock[method] = graph[method].bind(graph)
    }
    sound.ctx = clock
    const actor = dx || dz ? 1 : 0
    const shot = { type: 'shot', actor, x: ear.x + dx, y: ear.height * 0.84, z: ear.z + dz }
    const stone = sound.room.stone
    if (!stone) throw Error('Wall reflections unavailable')
    if (!reflect) stone.reflect = () => {}
    sound.play(shot, ear)
    const pcm = await graph.startRendering()
    return [pcm.getChannelData(0), pcm.getChannelData(1)]
  }

  for (const [name, offset, yaw, dx = 0, dz = 0] of scenarios) {
    const halfWidth = name === 'plaza' ? 1.5 * CELL : 0.5 * CELL
    const reference = await render(name, halfWidth, offset, yaw, dx, dz, false)
    const active = await render(name, halfWidth, offset, yaw, dx, dz, true)
    const channels = reference.map((signal, channel) => {
      const comparison = new Float32Array(2 * stride)
      comparison.set(signal)
      comparison.set(active[channel], stride)
      return comparison
    })
    let direct = 0, at = 0, peak = 0, delta = 0, reflected = 0
    for (const wave of channels) {
      for (let i = 0; i < stride; i++) {
        if (Math.abs(wave[i]) > direct) {
          direct = Math.abs(wave[i])
          at = i
        }
        const difference = Math.abs(wave[i + stride] - wave[i])
        if (difference > delta) {
          delta = difference
          reflected = i
        }
        peak = Math.max(peak, Math.abs(wave[i + stride]))
      }
    }
    if (!Number.isFinite(peak) || !direct || peak >= 1) throw Error('Invalid impulse response')
    const detected = delta / direct > 0.0001
    let late = 0, dryDifference = 0
    const reflectedEnergy = channels.map(wave => {
      let edge = 0
      for (let i = 0; i < stride; i++) {
        const diff = wave[i + stride] - wave[i]
        if (i < at + rate * 0.001) dryDifference = Math.max(dryDifference, Math.abs(diff))
        if (Math.abs(i - reflected) < rate * 0.001) edge += diff * diff
        if (i > at + rate * 0.06) late += wave[i + stride] ** 2
      }
      return edge
    })
    if (name === 'behindLeft') hidden = channels.map(wave => wave.slice(stride))
    if (name === 'behindRight') {
      channels.forEach((wave, c) => {
        for (let i = 0; i < stride; i++) {
          hiddenDifference = Math.max(hiddenDifference, Math.abs(hidden[c][i] - wave[i + stride]))
        }
      })
    }
    const image = Math.hypot(2 * (halfWidth - Math.abs(offset)), dz)
    records.push({
      name, offset, yaw: round(yaw), sourceDelta: [dx, dz],
      predictedMs: dx || dz > 6.5 ? null : round(1000 * (image - dz) / 343),
      measuredMs: detected ? round(1000 * (reflected - at) / rate) : null,
      returnRightMinusLeftDb: detected ? db(reflectedEnergy[1] / reflectedEnergy[0]) : null,
      returnVsDirectDb: detected ? db((delta / direct) ** 2) : null,
      lateVsDirectDb: db(late / (2 * direct * direct)), directChange: dryDifference,
      peakDb: db(peak * peak),
    })
  }
  return {
    design: 'Two fresh 48 kHz stereo graphs, identical timing, real game mix bus, wind muted. Differential peak measures geometry only. Predicted time is the geometric mirror even when a distant face is too quiet. Late energy starts 60 ms after direct peak. No microphone or live playback.',
    hiddenDifference, records,
  }
})()
