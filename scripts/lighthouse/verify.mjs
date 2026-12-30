// Only the private leaderboard process invokes this bundle. No HTTP listener,
// client-supplied module paths or simulation state.
import { readFileSync } from 'node:fs'
import { MATCH_TIME } from '../../src/config/balance'
import { InvalidReplay, REPLAY_VERSION, replaySolo, soloScore } from '../../src/core/soloReplay'

if (process.argv[2] === '--info') {
  console.log(JSON.stringify({ version: REPLAY_VERSION, seconds: MATCH_TIME }))
} else {
  const { version, seed, role, replay } = JSON.parse(readFileSync(0, 'utf8'))
  if (version !== REPLAY_VERSION) throw Error('Verifier changed during match')
  try {
    const game = replaySolo(seed, role, replay)
    console.log(JSON.stringify(soloScore(game.rankings())))
  } catch (error) {
    if (!(error instanceof InvalidReplay)) throw error
    process.exitCode = 2
  }
}
