import './shaders'
import type { Scene } from '@babylonjs/core/scene'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import type { GameSimulation } from '../core/GameSimulation'
import type { Actor, GameEvent, Role } from '../core/types'
import { STEP } from '../config/balance'
import { atelier, type Parts } from './Atelier'
import { StickmanRig } from './StickmanRig'
import { buildRuins } from './Ruins'
import { createSky } from './Sky'
import { createTreeline } from './Treeline'
import { Lighting } from './Lighting'
import { contactDelay } from './BladeStroke'
import { Effects } from './Effects'
import { Limbs } from './Limbs'
import { Coattails } from './Coattails'
import { Air } from './Air'
import { GroundCover } from './GroundCover'
import { Wards } from './Wards'
import { ViewBow } from './ViewBow'
import { ViewDaggers } from './ViewDaggers'
import { Scarf } from './Scarf'
import { Relics } from './Relics'

const emissive: Record<string, [number, number, number]> = {
  lamps: [1, 0.43, 0.115],
  'fx-gold': [0.84, 0.44, 0.09],
  'fx-ice': [0.08, 0.57, 0.74],
  'fx-red': [0.8, 0.08, 0.05],
  crystals: [0.04, 0.25, 0.38],

  glint: [0.42, 0.54, 0.68],
}

interface Assets {
  readonly scene: Scene
  readonly rigs: StickmanRig[]
  readonly parts: Parts
  readonly light: Lighting
  readonly effects: Effects
  readonly limbs: Limbs
  readonly wards: Wards
  bow?: ViewBow
  daggers?: ViewDaggers
  readonly coat: Coattails
  readonly air: Air
  readonly ground: GroundCover
  readonly scarf: Scarf
  readonly relics: Relics
}

// All stages use a single seed and remain owned by the same Babylon scene.
// Yield at expensive boundaries so a click can claim a partially built world.
function* assemble(
  scene: Scene,
  game: GameSimulation,
  seed: number,
  getRole: () => Role,
): Generator<void, Assets> {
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
  createTreeline(scene)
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
  const role = getRole()
  const bow = role === 'archer' ? new ViewBow(scene, light) : undefined
  const daggers = role === 'assassin' ? new ViewDaggers(scene, light) : undefined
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
  const relics = new Relics(scene, game, glow, horizon, light.lamps)
  glow.customEmissiveColorSelector = (mesh, _sub, _mat, out) => {
    const color = emissive[mesh.name]
    if (color) out.set(color[0], color[1], color[2], 1)
    else out.set(0, 0, 0, 1)
  }
  return { scene, rigs, parts, light, effects, limbs, wards, bow, daggers, coat, air, ground, scarf, relics }
}

export class WorldScene {
  private readonly stages: Generator<void, Assets>
  private loaded?: Assets
  private playerRole: Role
  private contacts: { due: number; event: GameEvent }[] = []

  constructor(
    scene: Scene,
    private game: GameSimulation,
    seed: number,
    staged = false,
  ) {
    this.playerRole = game.actors[0].role
    this.stages = assemble(scene, game, seed, () => this.playerRole)
    if (!staged) this.prepare(Infinity)
  }

  /** Safe both before assemble() completes (stores desired role only) and after. */
  setPlayerRole(role: Role): void {
    this.playerRole = role
    if (!this.loaded) return
    if (role === 'assassin') {
      this.loaded.bow?.dispose()
      this.loaded.bow = undefined
      this.ensureDaggers(this.loaded)
    } else {
      this.loaded.daggers?.dispose()
      this.loaded.daggers = undefined
      this.ensureBow(this.loaded)
    }
  }

  private ensureBow(assets: Assets): ViewBow {
    assets.bow ??= new ViewBow(assets.scene, assets.light)
    return assets.bow
  }

  private ensureDaggers(assets: Assets): ViewDaggers {
    assets.daggers ??= new ViewDaggers(assets.scene, assets.light)
    return assets.daggers
  }

  /** Finish at least one stage. Only fully built resources enter render(). */
  prepare(deadline: number): boolean {
    if (this.loaded) return true
    do {
      const next = this.stages.next()
      if (next.done) {
        this.loaded = next.value
        // Selection can land after the weapon construction yield but
        // before the generator returns. Retire that draft in this case too.
        this.setPlayerRole(this.playerRole)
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
    const assets = this.assets
    const { rigs } = assets
    if (e.type === 'shot') rigs[e.actor].shot = this.game.time
    if (e.type === 'slash') {
      const side = e.side ?? 1
      // Cleaves resolve within this tick. A single rebound, even for
      // multiple targets, with a sharper check against hard armour.
      let resistance = 0
      let contact: number | undefined
      for (const hit of this.game.events) {
        if (hit.type === 'hurt' && hit.source === e.actor) {
          const delay = contactDelay(e, e.yaw ?? 0, side, hit)
          contact = Math.min(contact ?? delay, delay)
          resistance = Math.max(resistance, hit.armorLost ? 1 : 0.58)
        }
      }
      rigs[e.actor].slash(this.game.time, side, resistance, contact)
      if (e.actor === 0 && (this.playerRole === 'assassin' || this.game.actors[0].role === 'assassin')) {
        this.ensureDaggers(assets).slash(this.game.time, side, resistance, contact)
      }
    }
    if ((e.type === 'hurt' || e.type === 'kill') && e.source !== undefined) {
      const blade = this.game.events.find(other => other.type === 'slash' && other.actor === e.source)
      if (blade) {
        const delay = contactDelay(blade, blade.yaw ?? 0, blade.side ?? 1, e)
        if (e.armorBroken) assets.wards.holdBreak(e.actor)
        this.contacts.push({ due: this.game.time + delay, event: e })
        return
      }
    }
    this.effect(e)
  }

  private effect(e: GameEvent) {
    const { rigs, effects, wards, light } = this.assets
    if (e.type === 'hurt')
      rigs[e.actor].impact(this.game.time, e, e.source === undefined ? undefined : this.game.actors[e.source])
    effects.event(e, rigs[e.actor].arrowTip)
    wards.event(e)
    light.event(e)
  }

  step() {
    const { rigs, ground } = this.assets
    for (let i = 0; i < rigs.length; i++) rigs[i].step(this.game.botAlert(i))
    ground.step(this.game.actors, this.game.time)
  }

  render(dt: number, distance: number, pose: Actor[], alpha: number, closeMix: number, warming = false) {
    const assets = this.assets
    const { rigs, ground, parts, scarf, limbs, coat, air, wards, effects, relics, light } = assets
    limbs.begin()
    coat.begin()
    const time = Math.max(0, this.game.time - STEP * (1 - alpha))
    // No timer callbacks: pause, slow frames and rematches all use the
    // interpolated wrist clock. Follow the body until the blade arrives.
    let waiting = 0
    for (const contact of this.contacts) {
      if (contact.due > time) {
        this.contacts[waiting++] = contact
        continue
      }
      const e = contact.event
      const { x, z } = pose[e.actor]
      const hit = e.hit && { x: x + e.hit.x - e.x, y: e.hit.y, z: z + e.hit.z - e.z }
      this.effect({ ...e, hit, x, z })
    }
    this.contacts.length = waiting
    const activeRole = pose[0].role
    this.playerRole = activeRole
    for (const a of pose) {
      const rig = rigs[a.id]
      rig.render(parts, time, dt, distance, scarf, limbs, coat, a, alpha, closeMix, light)
      if (a.id && a.charging && rig.arrowTip) effects.sightGlint(pose[0], a, rig.arrowTip)
    }
    const weaponMix = warming ? 1 : closeMix
    light.update(pose, rigs[0].arrowTip, weaponMix > 0)
    if (activeRole === 'assassin') {
      assets.bow?.render(pose[0], time, 0)
      this.ensureDaggers(assets).render(pose[0], time, weaponMix, rigs[0].carry)
    } else {
      this.ensureBow(assets).render(pose[0], time, weaponMix, rigs[0].carry)
      assets.daggers?.render(pose[0], time, 0)
    }
    scarf.flush()
    limbs.flush()
    coat.flush()
    air.render()
    ground.render(pose[0], alpha)
    wards.render(pose)
    for (const batch of Object.values(parts)) batch.flush()
    effects.render(dt, rigs[0].arrowTip, alpha, closeMix, assets.daggers)
    relics.render()
  }
}
