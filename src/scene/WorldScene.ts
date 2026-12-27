import './shaders'
import type { Scene } from '@babylonjs/core/scene'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { GameSimulation } from '../core/GameSimulation'
import type { Actor, GameEvent } from '../core/types'
import { STEP } from '../config/balance'
import { atelier, type Parts } from './Atelier'
import { StickmanRig } from './StickmanRig'
import { buildRuins } from './Ruins'
import { createSky } from './Sky'
import { Lighting } from './Lighting'
import { Effects } from './Effects'
import { Limbs } from './Limbs'
import { Coattails } from './Coattails'
import { Air } from './Air'
import { GroundCover } from './GroundCover'
import { Wards } from './Wards'
import { ViewBow } from './ViewBow'
import { Scarf } from './Scarf'
import { Relics } from './Relics'

const emissive: Record<string, [number, number, number]> = {
  lamps: [1, 0.43, 0.115],
  'fx-gold': [0.84, 0.44, 0.09],
  'fx-ice': [0.08, 0.57, 0.74],
  'fx-red': [0.8, 0.08, 0.05],
  crystals: [0.04, 0.25, 0.38],
  orbs: [0.09, 0.09, 0.115],

  glint: [0.42, 0.54, 0.68],
}

interface Assets {
  readonly rigs: StickmanRig[]
  readonly parts: Parts
  readonly light: Lighting
  readonly effects: Effects
  readonly limbs: Limbs
  readonly wards: Wards
  readonly weapon: ViewBow
  readonly coat: Coattails
  readonly air: Air
  readonly ground: GroundCover
  readonly scarf: Scarf
  readonly relics: Relics
}

// All stages use a single seed and remain owned by the same Babylon scene.
// Yield at expensive boundaries so a click can claim a partially built world.
function* assemble(scene: Scene, game: GameSimulation, seed: number): Generator<void, Assets> {
  scene.clearColor = new Color4(0.034, 0.079, 0.137, 1)
  scene.fogMode = 2
  scene.fogDensity = 0.037
  scene.fogColor = new Color3(0.139, 0.239, 0.346)
  scene.skipPointerMovePicking = true
  const skylight = new HemisphericLight('fill', Vector3.Up(), scene)
  skylight.diffuse.set(0.64, 0.82, 1)
  skylight.groundColor.set(0.22, 0.31, 0.46)
  skylight.intensity = 0.8
  const horizon = createSky(scene, game.actors[0].yaw)
  const glow = new GlowLayer('aura', scene, { mainTextureRatio: 0.5, blurKernelSize: 52 })
  glow.intensity = 0.55
  const light = new Lighting(scene, game, horizon)
  yield
  buildRuins(scene, game.maze, glow, seed, light)
  yield
  const parts = atelier(scene, light, glow)
  const rigs = game.actors.map((a) => new StickmanRig(a, game.maze))
  const wards = new Wards(scene, game)
  yield
  const weapon = new ViewBow(scene, light)
  yield
  const limbs = new Limbs(scene, light, glow, game)
  yield
  const coat = new Coattails(scene, light, glow)
  const air = new Air(scene, game, light)
  yield
  const ground = new GroundCover(scene, light, game.maze, seed)
  const scarf = new Scarf(scene, light, game)
  // The moving tails can completely cover a distant lantern. As with
  // the fixed collar, write their silhouette to the glow pass as black.
  glow.addIncludedOnlyMesh(scarf.mesh)
  yield
  const effects = new Effects(scene, game, glow)
  const relics = new Relics(scene, game, glow)
  glow.customEmissiveColorSelector = (mesh, _sub, _mat, out) => {
    const color = emissive[mesh.name]
    if (color) out.set(color[0], color[1], color[2], 1)
    else out.set(0, 0, 0, 1)
  }
  return { rigs, parts, light, effects, limbs, wards, weapon, coat, air, ground, scarf, relics }
}

export class WorldScene {
  private readonly stages: Generator<void, Assets>
  private loaded?: Assets

  constructor(
    scene: Scene,
    private game: GameSimulation,
    seed: number,
    staged = false,
  ) {
    this.stages = assemble(scene, game, seed)
    if (!staged) this.prepare(Infinity)
  }

  /** Finish at least one stage. Only fully built resources enter render(). */
  prepare(deadline: number): boolean {
    if (this.loaded) return true
    do {
      const next = this.stages.next()
      if (next.done) {
        this.loaded = next.value
        return true
      }
    } while (performance.now() < deadline)
    return false
  }

  private get assets() {
    if (!this.loaded) throw new Error('World rendered before preparation completed')
    return this.loaded
  }

  event(e: GameEvent) {
    const { rigs, effects, wards, light } = this.assets
    if (e.type === 'shot') rigs[e.actor].shot = this.game.time
    if (e.type === 'hurt') rigs[e.actor].hurt = this.game.time
    effects.event(e, rigs[e.actor].arrowTip)
    wards.event(e)
    light.event(e)
  }

  step() {
    const { rigs, ground } = this.assets
    for (const rig of rigs) rig.step()
    ground.step(this.game.actors, this.game.time)
  }

  render(dt: number, distance: number, pose: Actor[], alpha: number, closeMix: number, warming = false) {
    const { rigs, ground, parts, scarf, limbs, coat, weapon, air, wards, effects, relics, light } =
      this.assets
    limbs.begin()
    coat.begin()
    const time = Math.max(0, this.game.time - STEP * (1 - alpha))
    for (const a of pose) rigs[a.id].render(parts, time, dt, distance, scarf, limbs, coat, a, alpha, closeMix)
    light.update(pose, rigs[0].arrowTip)
    weapon.render(pose[0], time, warming ? 1 : closeMix)
    scarf.flush()
    limbs.flush()
    coat.flush()
    air.render()
    ground.render(pose[0], alpha)
    wards.render(pose)
    for (const batch of Object.values(parts)) batch.flush()
    effects.render(dt, rigs[0].arrowTip, alpha)
    relics.render()
  }
}
