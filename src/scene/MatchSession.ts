import { meterFor } from './LightMeter'
import { Scene } from '@babylonjs/core/scene'
import type { Engine } from '@babylonjs/core/Engines/engine'
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation'
import { GameSimulation } from '../core/GameSimulation'
import { commandFromKeys, type PlaybackCursor, type ReplayRecorder } from '../core/soloReplay'
import type { Reel } from '../core/Reel'
import { sameMoment, type RetakePlan } from '../core/Retake'
import { STEP } from '../config/balance'
import { ShoulderCamera } from './ShoulderCamera'
import { Batch } from './Batch'
import { WorldScene } from './WorldScene'
import { QUALITY_PROFILES, type QualityProfile } from './Quality'
import { Presentation } from './Presentation'
import { HudOverlay } from '../ui/HudOverlay'
import type { Controls } from './Controls'
import type { SoundEngine } from '../audio/SoundEngine'
import type { Actor, Role } from '../core/types'

export class MatchSession {
  reel?: Reel
  recording?: ReplayRecorder
  private readonly scene: Scene
  private readonly meter: SceneInstrumentation
  private readonly view: ShoulderCamera
  private readonly world: WorldScene
  private readonly motion: Presentation
  private hud?: HudOverlay
  private constructed: boolean
  private prepared: boolean
  private nextShader = -1
  private shaderWait?: number
  private accumulator = 0
  private loadStarted = 0
  private primed = false
  ready = false

  constructor(
    readonly seed: number,
    engine: Engine,
    private controls: Controls,
    private sound: SoundEngine,
    staged = false,
    playerRole: Role = 'archer',
    readonly game = new GameSimulation(seed, false, playerRole),
    private quality: QualityProfile = QUALITY_PROFILES.high,
  ) {
    this.constructed = !staged
    this.prepared = !staged
    this.motion = new Presentation(this.game.actors)
    this.scene = new Scene(engine)
    // Only Controls handles mouse input. Babylon's default pointer capture suppresses
    // the mouse events used for simultaneous right-drag and left-button charging.
    this.scene.detachControl()
    this.meter = new SceneInstrumentation(this.scene)
    try {
      this.view = new ShoulderCamera(this.scene, this.game.maze)
      this.view.update(this.game.actors[0], 0)
      this.world = new WorldScene(this.scene, this.game, seed, staged, false, quality)
    } catch (error) {
      this.meter.dispose()
      this.scene.dispose()
      throw error
    }
  }

  setQuality(quality: QualityProfile): void {
    this.quality = quality
    this.world.setQuality(quality)
  }

  setPlayerRole(role: Role): void {
    if (this.game.tick !== 0) return
    this.game.setPlayerRole(role)
    this.world.setPlayerRole(role)
    this.view.update(this.game.actors[0], 0)
    this.motion.save()
    this.primed = false
    this.ready = false
    if (this.nextShader >= 0) {
      this.nextShader = 0
      this.shaderWait = undefined
    }
  }

  start(enableControls = true) {
    this.hud ??= new HudOverlay(this.game)
    this.motion.save()
    this.loadStarted = performance.now()
    if (enableControls) this.controls.start(this.game.actors[0])
    this.sound.start(this.game)
  }

  /** CPU assembly and shader submission only. Before the click there is no
   * HUD, input capture, running clock, audio playback or rendered frame. */
  prepare(budgetMs: number): boolean {
    if (this.prepared) return true
    const deadline = performance.now() + budgetMs
    if (!this.constructed) {
      this.constructed = this.world.prepare(deadline)
      if (!this.constructed || performance.now() >= deadline) return false
    }
    if (this.scene.isLoading) return false
    // Populate the actual instance buffers first, so Babylon selects the
    // same shader variants as the first render rather than unused fallbacks.
    if (this.nextShader < 0) {
      this.view.present(this.game.actors[0])
      this.world.render(0, this.view.distance, this.motion.sample(0), 0, this.view.weaponMix, true)
      this.nextShader = 0
    }
    while (this.nextShader < this.scene.meshes.length) {
      if (performance.now() >= deadline) return false
      const mesh = this.scene.meshes[this.nextShader++]
      Batch.prepareShader(mesh)
    }
    // Include the first-use attack and ward variants in the idle budget.
    this.shaderWait ??= performance.now()
    if (performance.now() - this.shaderWait < 150 && !this.scene.meshes.every(Batch.prepareShader)) return false
    this.prepared = true
    return true
  }

  private activeShadersReady() {
    return this.scene.meshes.every((m) => !m.isEnabled() || m.isReady(true))
  }

  // Don't charge a player any match time for downloading textures, filling
  // the first frame's vertex buffers or compiling the initial shader variants.
  warmUp() {
    if (this.ready) return
    const elapsed = performance.now() - this.loadStarted
    if (elapsed > 15000) throw new Error('Battlefield failed to initialize')
    if (!this.prepared) {
      this.prepare(7)
      return
    }
    if (this.scene.isLoading) return
    // Prime the first-person shader behind the overlay, then spend the next
    // animation frame presenting the real camera. Never render both in one frame.
    this.ready = this.primed
    // Locking needs the original click. Clear the input accumulated behind
    // the loading overlay without releasing that lock or requesting it twice.
    if (this.ready) this.controls.reset(this.game.actors[0])
    this.frame(0)
    if (!this.primed) {
      this.primed = this.activeShadersReady()
    }
  }

  stop() {
    this.controls.stop()
    this.game.cancelDraw()
    this.recording?.interrupt()
    this.sound.stop()
    this.accumulator = 0
  }

  // Reconstruct the short visual lead-in only on a separate local scene.
  // The original session and all of its recorded inputs stay put.
  primeRetake(cursor: PlaybackCursor, plan: RetakePlan) {
    if (cursor.game!==this.game || this.game.tick!==plan.lead || !this.prepared || this.hud)
      throw Error('Invalid rehearsal state')
    const {game,world,view}=this
    world.resetFilm(plan.source.get(plan.lead))
    view.distance=cursor.arm
    for(const e of game.events)world.event(e)
    world.step()
    while (game.tick<plan.first) {
      this.motion.save()
      if(!cursor.advance())throw Error('Missing input history')
      for(const e of game.events)world.event(e)
      view.update(game.actors[0],STEP)
      world.step()
    }
    if(!sameMoment(game,plan.source.get(plan.first)))throw Error('Input replay diverged')
    view.distance=cursor.arm
    this.motion.save()
  }

  frame(delta: number, through = Infinity) {
    const { game, controls, view } = this
    const player = game.actors[0]
    this.accumulator = Math.min(this.accumulator + delta, 5 * STEP)
    while (this.accumulator >= STEP && !game.done && game.tick < through) {
      this.accumulator -= STEP
      const input = player.hp ? controls.sample() : undefined
      this.recording?.record(input)
      const command = input && commandFromKeys(input, view.shotOrigin)
      this.motion.save()
      game.step(command)
      this.presentStep()
    }
    this.render(delta, game.tick >= through ? 1 : this.accumulator / STEP)
  }

  savePose(middle=false) {
    if(middle)this.motion.saveMiddle()
    else this.motion.save()
  }

  // Solo advances locally. A network client presents the same effects and
  // animation steps after applying each tick supplied by the host.
  presentStep() {
    const { game, controls, view, world, hud, sound } = this
    if (!hud) throw Error('The session must be started before rendering')
    const player = game.actors[0]
    if(this.reel){
      this.reel.record(game,world.breaksLantern)
      world.remember(this.reel.get(game.tick))
    }
    sound.update(game)
    for (const e of game.events) {
      if (!e.actor && (e.type === 'kill' || e.type === 'respawn')) {
        // Preserve the held map and right drag across spectator time.
        // Movement, shots and the old heading never enter the next life.
        controls.reset(player, { keepView: true })
      }
      const surface=world.event(e)
      hud.event(e)
      sound.play(e, player,surface)
    }
    view.update(player, STEP)
    world.step(sound)
  }

  render(delta: number, alpha: number, preview?: (self: Actor) => void) {
    const { game, controls, view, world, hud, sound } = this
    if (!hud) throw Error('The session must be started before rendering')
    const player = game.actors[0]
    if (player.role === 'archer') sound.draw(player.charging)
    const pose = this.motion.sample(alpha)
    preview?.(pose[0])
    view.present(pose[0])
    world.render(delta, view.distance, pose, alpha, view.weaponMix, !this.ready)
    this.scene.render()
    hud.render(
      game.sight(preview ? pose[0] : player,player.charge,view.camera.position),
      controls.fallback,
      view.project,
      view.weaponMix ? 0 : view.distance,
      controls.mapExpanded,
    )
  }

  stats() {
    const scene = this.scene,
      engine = scene.getEngine()
    const observers = [engine, scene, this.view.camera].reduce(
      (count, source) =>
        count +
        Object.entries(source).reduce(
          (n, [key, obj]) => (key.endsWith('Observable') && obj?.observers ? n + obj.observers.length : n),
          0,
        ),
      0,
    )
    return {
      meshes: scene.meshes.length,
      materials: scene.materials.length,
      textures: scene.textures.length,
      observers,
      scenes: engine.scenes.length,
      drawCalls: this.meter.drawCallsCounter.current,
      fps: Math.round(engine.getFps()),
      width: engine.getRenderWidth(),
      height: engine.getRenderHeight(),
      camera: this.view.camera.position.asArray(),
      fov: this.view.camera.fov,
      exposure:meterFor(scene).gain.x,
      arm: this.view.distance,
      closeMix: this.view.closeMix,
      time: this.game.time,
      ready: this.ready,
      role: this.game.actors[0].role,
      audio: this.sound.stats(),
      seed: this.seed,
      fallback: this.controls.fallback,
    }
  }

  dispose() {
    if (this.hud) {
      this.stop()
      this.hud.dispose()
    }
    this.meter.dispose()
    this.scene.dispose()
  }
}
