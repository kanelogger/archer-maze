import './shaders'
import type { Scene } from '@babylonjs/core/scene'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { GameSimulation } from '../core/GameSimulation'
import { keyInterval, type Still } from '../core/Reel'
import type { SoundEngine } from '../audio/SoundEngine'
import { hasLineOfSight } from '../core/collision'
import { distanceSq } from '../core/math'
import type { Actor, Arrow, GameEvent, Role } from '../core/types'
import { STEP } from '../config/balance'
import { atelier, type Parts } from './Atelier'
import { StickmanRig } from './StickmanRig'
import { buildRuins } from './Ruins'
import { Banners } from './Banners'
import { orderCourtyard, rigVisibility } from './RuinsVisibility'
import { buildCloister } from './Cloister'
import { carvingSites, installCarvings } from './Carvings'
import { bindFittings, wallFittings } from './WallFittings'
import { createSky } from './Sky'
import { createTreeline } from './Treeline'
import { createAbbey } from './Abbey'
import { Lighting } from './Lighting'
import type { FallenLamp } from './Lanterns'
import { LampDebris } from './LampDebris'
import { QUALITY_PROFILES, type QualityProfile } from './Quality'
import { contactDelay, strokeContacts } from './BladeStroke'
import { Effects, contactNormal, mountShot } from './Effects'
import { ImpactTraces } from './ImpactTraces'
import { ArrowRemains, strikeMaterial } from './Arrowcraft'
import { Limbs } from './Limbs'
import { Coattails } from './Coattails'
import { Air } from './Air'
import { Rain } from './Rain'
import { Slipstream } from './Slipstream'
import { Gongs } from './Gongs'
import { BellCrest } from './BellCrest'
import { Ravens } from './Ravens'
import { Meridian } from './Meridian'
import { Fountains } from './Fountains'
import { weatherAt } from '../core/Weather'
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
  crystals: [0.014, 0.096, 0.18],

  glint: [0.42, 0.54, 0.68],
}

const glowColor: NonNullable<GlowLayer['customEmissiveColorSelector']> = (mesh, _sub, _mat, out) => {
  const color = emissive[mesh.name]
  if (color) out.set(color[0], color[1], color[2], 1)
  else out.set(0, 0, 0, 1)
}

// Babylon fixes the render-target ratio at layer creation. Preserve both
// light sources and black occluders, including temporarily hidden batches.
function createGlow(scene: Scene, ratio: number, previous?: GlowLayer) {
  const included = previous && scene.meshes.filter((m): m is Mesh => m instanceof Mesh && previous.hasMesh(m))
  previous?.dispose()
  const layer = new GlowLayer('aura', scene, { mainTextureRatio: ratio, blurKernelSize: 52 })
  layer.intensity = 0.55
  layer.customEmissiveColorSelector = glowColor
  if (included) for (const mesh of included) layer.addIncludedOnlyMesh(mesh)
  return { layer, ratio }
}

// Only a short keyframe every 400 ms. Weak keys track the existing film
// ring, including its pinned highlight. No live meshes survive a rematch.
type Contact={due:number;event:GameEvent; height?:number}
const continuity=new WeakMap<Still,{
  tick:number
  remains:ReturnType<ArrowRemains['capture']>
  ground:ReturnType<GroundCover['capture']>
  fallen:readonly FallenLamp[]
  crushed:ReturnType<LampDebris['capture']>
  birds:ReturnType<Ravens['capture']>
  cloth:ReturnType<Banners['capture']>
  daggers?:ReturnType<ViewDaggers['capture']>
  strikes:number[]
  peals:number[]
  contacts:Contact[]
}>()

interface Assets {
  readonly scene: Scene
  readonly rigs: StickmanRig[]
  readonly visible: ReturnType<typeof rigVisibility>
  readonly parts: Parts
  readonly light: Lighting
  aura: ReturnType<typeof createGlow>
  readonly effects: Effects
  readonly remains: ArrowRemains
  readonly traces: ImpactTraces
  readonly lampDebris:LampDebris
  readonly limbs: Limbs
  readonly wards: Wards
  bow?: ViewBow
  daggers?: ViewDaggers
  readonly coat: Coattails
  readonly air: Air
  readonly rain: Rain
  readonly wake: Slipstream
  readonly fountains: Fountains
  readonly gongs: Gongs
  readonly banners: Banners
  readonly crest: BellCrest
  readonly birds: Ravens
  readonly dial: Meridian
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
  planar: boolean,
  getQuality: () => QualityProfile,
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
  const horizon = createSky(scene, game.entrance.yaw, () => game.time)
  createTreeline(scene, game.entrance.yaw, () => game.time)
  createAbbey(scene, game.entrance.yaw, () => game.time)
  const quality = getQuality()
  const aura = createGlow(scene, quality.glowRatio)
  const glow = aura.layer
  const light = new Lighting(scene, game, horizon, planar, quality)
  yield
  buildRuins(scene, game.maze, glow, seed, light)
  const banners=new Banners(scene,game,light)
  orderCourtyard(scene)
  yield
  const { gates, drains, alcoves } = buildCloister(scene, game.maze, glow, seed, light)
  yield
  const sculpture = carvingSites(game.maze, light, seed, drains, alcoves)
  installCarvings(scene, game.maze, light, sculpture)
  bindFittings(scene.getMeshByName('walls') as Mesh, wallFittings(game.maze,gates,drains,sculpture))
  const remains = new ArrowRemains(game.maze, gates, sculpture)
  const traces=new ImpactTraces(scene,light.lamps)
  const lampDebris=new LampDebris(scene,game)
  yield
  const parts = atelier(scene, light, glow)
  const rigs = game.actors.map((a) => new StickmanRig(a, game.maze))
  const visible = rigVisibility(game.maze, light.moon)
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
  const rain = new Rain(scene, light)
  const wake = new Slipstream(scene, game.maze)
  const fountains = new Fountains(scene, game, light, sculpture)
  const gongs = new Gongs(scene, game, light, glow)
  const crest = new BellCrest(scene, game)
  const birds = new Ravens(scene, game, light.moon)
  const dial = new Meridian(scene, game)
  yield
  const ground = new GroundCover(scene, light, game.maze, seed, fountains)
  const scarf = new Scarf(scene, light, game)
  // The moving tails can completely cover a distant lantern. As with
  // the fixed collar, write their silhouette to the glow pass as black.
  glow.addIncludedOnlyMesh(scarf.mesh)
  yield
  const effects = new Effects(scene, game, glow, parts)
  const relics = new Relics(scene, game, glow, horizon, light.lamps)
  return { scene, rigs, visible, parts, light, aura, effects, remains, traces, lampDebris, limbs, wards, bow, daggers, coat, air, rain, wake, fountains, gongs, banners, crest, birds, dial, ground, scarf, relics }
}

export class WorldScene {
  private readonly stages: Generator<void, Assets>
  private loaded?: Assets
  private playerRole: Role
  private contacts:Contact[]=[]
  private quality: QualityProfile

  constructor(
    scene: Scene,
    private game: GameSimulation,
    seed: number,
    staged = false,
    planar = false,
    quality: QualityProfile = QUALITY_PROFILES.high,
  ) {
    this.quality = quality
    this.playerRole = game.actors[0].role
    this.stages = assemble(scene, game, seed, () => this.playerRole, planar, () => this.quality)
    if (!staged) this.prepare(Infinity)
  }

  setQuality(quality: QualityProfile) {
    this.quality = quality
    const assets = this.loaded
    if (!assets) return
    assets.light.setQuality(quality)
    if (assets.aura.ratio !== quality.glowRatio)
      assets.aura = createGlow(assets.scene, quality.glowRatio, assets.aura.layer)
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
        // The menu may have changed quality after the first idle slice.
        this.setQuality(this.quality)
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

  readonly breaksLantern=(event:GameEvent)=>!!this.assets.light.lanterns.query(event)

  remember(frame:Still) {
    for(const event of frame.events) {
      if(event.type!=='shot')continue
      const rig=this.assets.rigs[event.actor]
      mountShot(event,rig.arrowTip,rig.arrowNock)
    }
    if(frame.tick%keyInterval){
      // A live ring slot is reused for a different tick on each wrap.
      // Its pinned highlight, if any, owns a separate Still object.
      continuity.delete(frame)
      return
    }
    const {remains,birds,gongs,dial}=this.assets
    continuity.set(frame,{
      tick:frame.tick,remains:remains.capture(),birds:birds.capture(),
      ground:this.assets.ground.capture(),cloth:this.assets.banners.capture(),
      fallen:this.assets.light.lanterns.fallen,
      crushed:this.assets.lampDebris.capture(),
      daggers:this.assets.daggers?.capture(),
      strikes:gongs.capture(),peals:dial.capture(),contacts:this.contacts.slice(),
    })
  }

  /** Only a cinema scene can seek. Keep immutable geometry, programs,
   * textures and instance buffers. Never rewind the active match. */
  resetFilm(frame:Still) {
    const a = this.assets
    const memory=continuity.get(frame)
    const snapshot=memory?.tick===frame.tick?memory:undefined
    this.contacts.length = 0
    if(snapshot)this.contacts.push(...snapshot.contacts)
    for (const actor of this.game.actors) {
      const rig=new StickmanRig(actor, this.game.maze)
      rig.restoreStride(frame.stride[actor.id])
      a.rigs[actor.id] = rig
    }
    a.effects.resetFilm()
    a.daggers?.resetFilm(snapshot?.daggers)
    a.crest.resetFilm()
    a.remains.resetFilm(snapshot?.remains)
    a.ground.resetFilm(this.game.time,snapshot?.ground)
    a.rain.resetFilm()
    a.wake.reset()
    a.lampDebris.resetFilm(snapshot?.crushed)
    a.coat.resetFilm()
    a.scarf.resetFilm()
    a.light.resetFilm()
    if(a.light.lanterns.fallen.length||snapshot?.fallen.length) {
      a.light.lanterns.resetFilm(snapshot?.fallen)
      a.relics.relight()
    }
    a.wards.resetFilm()
    a.birds.resetFilm(snapshot?.birds)
    a.gongs.resetFilm(snapshot?.strikes)
    a.banners.resetFilm(snapshot?.cloth)
    a.dial.resetFilm(snapshot?.peals)
  }

  follow(shaft?:Arrow){
    this.assets.effects.following=shaft?.id
    this.assets.relics.following=shaft
  }

  event(e: GameEvent) {
    const assets = this.assets
    const { rigs } = assets
    if(e.arrival!==undefined) {
      this.contacts.push({due:this.game.time-STEP*(1-e.arrival),event:e})
      if(assets.light.lanterns.query(e))return 'glass'
      if (e.type==='impact' && e.y!==undefined)
        return e.plaza!==undefined?'iron':strikeMaterial(assets.remains.gates,{x:e.x,z:e.z,y:e.y},assets.remains.sculpture)
      return
    }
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
      const path = rigs[e.actor].slash(this.game.time, side, resistance, contact)
      assets.effects.bindBlade(e.actor, path)
      const eye = assets.scene.activeCamera?.position
      const player = this.game.actors[0]
      if (eye && distanceSq(player, e) < 13 ** 2 && this.game.actors[e.actor].y < .55) {
        const { radius } = strokeContacts(e, e.yaw ?? 0, this.game.events)
        assets.ground.cut(e, radius, this.game.time, player, eye)
        assets.rain.cut(e, radius, this.game.time, this.game.maze, player)
      }
      if (e.actor === 0 && (this.playerRole === 'assassin' || this.game.actors[0].role === 'assassin')) {
        this.ensureDaggers(assets).slash(this.game.time, side, resistance, contact)
      }
    }
    if (!e.returned && (e.type === 'hurt' || e.type === 'kill') && e.source !== undefined) {
      const blade = this.game.events.find(other => other.type === 'slash' && other.actor === e.source)
      if (blade) {
        const delay = contactDelay(blade, blade.yaw ?? 0, blade.side ?? 1, e)
        if (e.armorBroken) assets.wards.holdBreak(e.actor)
        this.contacts.push({ due: this.game.time + delay, event: e, height: this.game.actors[e.actor].y })
        return
      }
    }
    return this.effect(e)
  }

  private effect(e: GameEvent,at=this.game.time) {
    const { rigs, effects, wards, light } = this.assets
    if (e.type === 'deflect' && !e.actor) this.assets.daggers?.parry(at, e, this.game.actors[0])
    if (e.type === 'shatter') {
      this.assets.remains.shatter(e,at)
      this.assets.crest.fracture(e,at)
    }
    if (e.type === 'impact' && e.y !== undefined && e.y < .01 && e.incoming) {
      const depth = this.assets.fountains.depth(e, weatherAt(this.game.time).wet)
      const energy = (depth - .46) * (1.4 + Math.min(1, -e.incoming.y * .09))
      this.assets.rain.splash({ x: e.x, z: e.z, y: 0 }, at, energy, e.incoming.x, e.incoming.z)
    }
    if (e.type === 'hurt')
      rigs[e.actor].impact(at, e, e.source === undefined ? undefined : this.game.actors[e.source])
    let surface
    if(e.type==='kick') {
      const wall=this.assets.remains.bootMark(e,at,this.game.actors[e.actor].scale)
      surface=wall?.kind
      rigs[e.actor].wallKick(e,at,wall?.depth??0)
      // The visual contact is on top of the timber, metal or stone.
      // Keep the authoritative wall plane on the original event.
      if(wall)e={...e,hit:wall.point}
      const eye=this.assets.scene.activeCamera?.position
      if(eye)this.assets.ground.kick(e,at,this.game.actors[0],eye)
    }
    if((e.type==='impact'||e.type==='chime'&&e.incoming)&&e.y!==undefined) {
      const point=e.hit??{x:e.x,y:e.y,z:e.z}
      const glass=light.lanterns.strike(e,at)
      if(glass)this.assets.relics.relight()
      surface=this.assets.remains.strike(e,contactNormal(this.game.maze,point),at,!!glass)
    }
    effects.event(e,rigs[e.actor].arrowTip,surface,rigs[e.actor].arrowNock,at)
    this.assets.wake.event(e, this.game.actors[e.actor], at)
    this.assets.gongs.event(e)
    this.assets.birds.event(e)
    this.assets.dial.event(e)
    wards.event(e)
    light.event(e,surface==='glass')
    return surface
  }

  step(sound?: SoundEngine) {
    const { rigs, ground, light, rain } = this.assets
    const { time, actors, maze } = this.game
    const {wet,rain:falling}=weatherAt(time)
    this.assets.banners.step(falling,sound)
    // Catch up when a display frame (or a seek) spans multiple ticks.
    let left=0
    for(const item of this.contacts) {
      if(item.event.arrival!==undefined && item.due<=time-STEP)
        this.effect(item.event,item.due)
      else this.contacts[left++]=item
    }
    this.contacts.length=left
    this.assets.fountains.step(rain, sound)
    for (let i = 0; i < rigs.length; i++) {
      const rig = rigs[i], actor = actors[i]
      rig.step(this.game.botAlert(i))
      for (const boot of rig.boots) {
        if (!boot.landed || !actor.hp || actor.y > 0) continue
        const { ankle, yaw, side } = boot
        light.footfall(i, ankle, yaw, actor.scale, side)
        this.assets.remains.kick(actor,ankle,time)
        if(light.lanterns.fallen.length){
          const shards=this.assets.lampDebris.press(light.lanterns.fallen,actor,boot,time)
          if(shards)sound?.crunch(ankle,shards)
        }
        if (i && (distanceSq(actors[0], ankle) > 225 || !hasLineOfSight(maze, actors[0], ankle))) continue
        const depth = this.assets.fountains.depth(ankle, wet)
        const load = boot.impact * Math.sqrt(actor.scale)
        if (!boot.paired) sound?.landing(actor, ankle, depth, boot.pivoted, boot.impact, side > 0)
        if (load) {
          ground.land(actor, ankle, boot.impact, wet, time, actors[0])
          if (depth > .25) light.waterStrike(ankle, time + .027, .8 * load)
        }
        if (depth < (load ? .36 : .54)) continue
        const force = load > 0 ? (.31 + depth) * load :
          (depth - .38) * (boot.pivoted ? .61 : 1.61) * Math.sqrt(actor.scale)
        rain.splash(ankle, time, force, actor.vx, actor.vz)
      }
    }
    this.assets.wake.step(actors, time, wet, light, rain)
    this.assets.crest.step(ground,this.assets.remains,sound)
    this.assets.remains.step(time,(at,energy)=>{
      if(distanceSq(at,actors[0])>144 || !hasLineOfSight(maze,actors[0],at))return
      const pool=this.assets.fountains.depth(at,wet)
      if(pool>.54){
        light.waterStrike(at,time,energy*.6)
        rain.splash(at,time,.57*pool*energy,0,0)
      }
      sound?.shaftDrop(at,energy,pool)
    })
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
        if(contact.event.flight)effects.finalArc(contact.event.flight,alpha)
        this.contacts[waiting++] = contact
        continue
      }
      const e = contact.event
      if(e.arrival!==undefined){
        this.effect(e,contact.due)
        continue
      }
      const { x, y, z } = pose[e.actor]
      const hit = e.hit && { x: x + e.hit.x - e.x, y: y + e.hit.y - (contact.height ?? y), z: z + e.hit.z - e.z }
      this.effect({ ...e, hit, x, z })
    }
    this.contacts.length = waiting
    const activeRole = pose[0].role
    this.playerRole = activeRole
    for (const a of pose) {
      const rig = rigs[a.id]
      const visible = warming || assets.visible(a, this.game.actors[0], assets.scene.activeCamera?.position)
      rig.render(parts, time, dt, distance, scarf, limbs, coat, a, alpha, closeMix, light, visible)
      if (a.id && a.charging && rig.arrowTip) effects.sightGlint(pose[0], a, rig.arrowTip)
    }
    const weaponMix = warming ? 1 : closeMix
    assets.crest.render(time,light)
    light.update(pose, rigs[0].arrowTip, weaponMix > 0,time)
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
    assets.fountains.render(time)
    assets.rain.render(time)
    assets.wake.render(pose, time)
    assets.gongs.render(time)
    assets.banners.render(time,alpha)
    assets.traces.render(assets.remains.scars,time)
    assets.lampDebris.render(light.lanterns.fallen,time)
    assets.birds.render(time, warming)
    assets.dial.render(time)
    ground.render(pose[0], alpha)
    wards.render(pose)
    assets.remains.render(parts,time,alpha,assets.scene.activeCamera!.position)
    effects.render(dt, rigs[0].arrowTip, alpha, closeMix, assets.daggers)
    for (const batch of Object.values(parts)) batch.flush()
    relics.render()
  }
}
