// ego-lite dev page. Compare main-thread preparation inside an offline graph.
// The background compute time is separate from the upload and synchronous DSP.
export async function measureAudioStartup(page) {
  const url = new URL(await page.url())
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    !(await page.evaluate(() => window.__debug?.stats().state === 'home'))
  )
    throw Error('Expected local dev title screen')
  const rows = []
  for (const rate of [48000, 44100]) {
    // Alternate the order to reduce first-run and temperature effects.
    for (let i = 0; i < 12; i++) {
      const shouldPrepare = [false, true, true, false][i % 4]
      const row = await page.evaluate(
        async ({ rate, shouldPrepare }) => {
          const { SoundEngine } = await import('/src/audio/SoundEngine.ts')
          const audio = new SoundEngine()
          const begin = performance.now()
          if (shouldPrepare && !(await audio.prime())) throw Error('Unable to precompute')
          const prepared = performance.now() - begin
          const graph = new OfflineAudioContext(2, 512, rate)
          audio.ctx = graph
          const start = performance.now()
          audio.prepare(graph)
          const main = performance.now() - start
          for (let i = 0; i < 60 && (audio.accents.size < 5 || audio.layered.size < 2); i++)
            await new Promise((ready) => setTimeout(ready, 10))
          if (audio.layered.size !== 2 || audio.accents.size !== 5) throw Error('Foley decode incomplete')
          const st = audio.stats()
          await graph.startRendering()
          audio.ctx = undefined
          audio.dispose()
          return { rate, shouldPrepare, used: st.usedPreparedRate, main, workerTime: prepared }
        },
        { rate, shouldPrepare },
      )
      if (row.used !== (shouldPrepare ? rate : 0)) throw Error('Unexpected preparation strategy')
      rows.push(row)
    }
  }
  return rows
}
