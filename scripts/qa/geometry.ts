// bun scripts/qa/geometry.ts [--worker]
// CPU construction only. No image decoding, WebGL upload, shader compilation or rendering.
// Fresh process = cold cache. The remaining rows reuse only production CPU caches.
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Logger } from '@babylonjs/core/Misc/logger'
import { Scene } from '@babylonjs/core/scene'
import { GameSimulation } from '../../src/core/GameSimulation'
import { atelier } from '../../src/scene/Atelier'
import { material } from '../../src/scene/Batch'
import { gloveInput, gloveSurface } from '../../src/scene/GloveSurface'
import type { Lighting } from '../../src/scene/Lighting'
import { Limbs } from '../../src/scene/Limbs'
import { buildRuins } from '../../src/scene/Ruins'
import { ViewBow, primeGloves } from '../../src/scene/ViewBow'
import { HandPattern } from '../../src/scene/ViewHands'

Logger.LogLevels = Logger.ErrorLogLevel
const engine = new NullEngine()
// Contact shadows need a canvas to fill a radial gradient; exclude texture painting.
engine.createCanvas = ((width: number, height: number) => ({
  width, height,
  getContext: () => ({ fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }) }),
})) as typeof engine.createCanvas

const run = () => {
  const scene = new Scene(engine)
  const glow = new GlowLayer('profile', scene)
  const shared = material(scene, 'profile')
  const elapsed: Record<string, number> = {}
  function measure<T>(stage: string, operation: () => T): T {
    const start = performance.now()
    const result = operation()
    elapsed[stage] = Math.round((performance.now() - start) * 1000) / 1000
    return result
  }
  const game = measure('simulation', () => new GameSimulation(37))
  const lighting = {
    lamps: [], spawn: game.actors[0], moon: Vector3.Up(), surface: () => shared, cast() {},
  } as unknown as Lighting
  measure('ruins', () => buildRuins(scene, game.maze, glow, 37, lighting))
  measure('outfits', () => atelier(scene, lighting, glow))
  measure('viewBow', () => new ViewBow(scene, lighting))
  measure('limbs', () => new Limbs(scene, lighting, glow, game))
  const bowVertices = scene.getMeshByName('first person recurve')!.getTotalVertices()
  scene.dispose()
  return { elapsed, bowVertices }
}

const useWorker = process.argv.includes('--worker')
const start = performance.now()
const pending = useWorker ? primeGloves() : undefined
const mainMs = performance.now() - start
const ready = await pending
if (useWorker && !ready) throw Error('Worker could not prepare the gloves')
const menu = useWorker ? { mainMs, readyMs: performance.now() - start } : null
const cold = run()
const warm = Array.from({ length: 5 }, run)
for (const result of warm) {
  if (cold.bowVertices !== result.bowVertices) throw new Error('Geometry changed across identical rematches')
}
engine.dispose()

// A separate, uncached pass accounts for the work moved to the worker.
// Do not include these stages again in the first-match total.
const offline = [false, true].map(draw => {
  const origin = draw ? new Vector3(.031, .074, -.234) : Vector3.Zero()
  const start = performance.now()
  const input = gloveInput(new HandPattern(draw, origin, Vector3.Zero()), origin)
  const prepared = performance.now()
  const skin = gloveSurface(input)
  const finished = performance.now()
  const bytes = Object.values(skin).reduce((sum, buffer) => sum + buffer.byteLength, 0)
  return { hand: draw ? 'string' : 'grip', pattern: prepared - start, surface: finished - prepared, bytes }
})
console.log(JSON.stringify({ units: 'ms', menu, cold, warm: warm.map(r => r.elapsed), offline }, null, 2))
