import type { Scene } from '@babylonjs/core/scene'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Vector3, Vector4 } from '@babylonjs/core/Maths/math.vector'
import { Color4 } from '@babylonjs/core/Maths/math.color'
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import '@babylonjs/core/Shaders/ShadersInclude/instancesVertex'
import '@babylonjs/core/Shaders/ShadersInclude/instancesDeclaration'
import type { GameSimulation } from '../core/GameSimulation'
import type { GameEvent, Vec3 } from '../core/types'
import { SIZE, POWERS, RESPAWN, MAX_CHARGE, VISION, WALL_HEIGHT } from '../config/balance'
import { aimCandidate, hasLineOfSight, muzzle, sweep, wallFraction } from '../core/collision'
import { clamp, distanceSq, forward } from '../core/math'
import { moonDirection, skyFrame } from './Sky'
import { media } from '../media'
import { scarves } from './Scarf'
import { lampMount } from './Air'
import { blinkAt, Gaze } from './Cowl'
import { crystalPose, orbPose } from './Crystal'
import vertexSource from './glsl/surface.vert?raw'
import surfaceGLSL from './glsl/surface.frag?raw'
import reflection from './glsl/reflection.glsl?raw'
import weapon from './glsl/weapon.glsl?raw'
import ashlar from './glsl/ashlar.glsl?raw'
import yew from './glsl/yew.glsl?raw'
import eyes from './glsl/eyes.glsl?raw'
import depth from './glsl/depth.frag?raw'

const surface = surfaceGLSL.replace('/* REFLECTION */', reflection)
export const weaponLight = reflection + '\n' + weapon
const textures = {
  wall: 'granite',
  cloak: 'cloak',
  quiver: 'quiver',
  edge: 'masonry',
  paving: 'paving',
  cloth: 'weave',
  scarf: 'wool',
  wrap: 'wool',
  banner: 'weave',
  ivy: 'ivy',
  foliage: 'botanicals',
  leather: 'leather',
  skin: 'brow',
  brass: 'leather',
  iron: 'leather',
  leaf: 'masonry',
  wood: 'leather',
}
type Finish = keyof typeof textures
const reflectsSky = (key: string) => key === 'paving' || key === 'iron' || key === 'brass'
export const surfaceImages = [...new Set(Object.values(textures))]
const shadowUniforms = ['world', 'shadowOrigin', 'rightAxis', 'upAxis', 'moon', 'seconds', 'cutHeight']
const slots = 13
type Flare = Vec3 & { born: number; shield: boolean; energy: number; finisher: boolean }

function ease(x: number) {
  const v = clamp(x, 0, 1)
  return v * v * (3 - 2 * v)
}

function ambientOcclusion(scene: Scene, game: GameSimulation) {
  const map = new DynamicTexture('baked ambient occlusion', 1024, scene, true)
  const c = map.getContext() as CanvasRenderingContext2D
  c.fillStyle = 'white'
  c.fillRect(0, 0, 1024, 1024)
  const width = 1024 / SIZE
  const mask = new Path2D()
  game.maze.walls.forEach((wall, i) => {
    if (wall) mask.rect((i % SIZE) * width, Math.floor(i / SIZE) * width, width + 0.1, width + 0.1)
  })
  c.shadowBlur = 24
  c.shadowColor = 'black'
  c.fillStyle = '#141414'
  c.fill(mask)
  c.shadowBlur = 5
  c.fill(mask)
  map.update(false)
  return map
}

/** Shared lighting for terrain, equipment and characters. One texel-stabilized
 * directional shadow frustum follows the player, never the camera's yaw. */
export class Lighting {
  readonly lamps: Vec3[] = []
  readonly handLamps = new Array<number>(slots * 4).fill(0)
  readonly handColors = new Array<number>(slots * 3).fill(0)
  handSun = 1
  readonly spawn
  readonly moon: Vector3
  private readonly right: Vector3
  private readonly up: Vector3
  private readonly target: RenderTargetTexture
  private readonly origin = new Vector3()
  private readonly focus = new Vector3()
  private readonly maps = new Map<string, Texture>()
  private readonly materials = new Map<string, ShaderMaterial>()
  private readonly ao: DynamicTexture
  private readonly locations = new Array<number>(slots * 4).fill(0)
  private readonly radiance = new Array<number>(slots * 3).fill(0)
  private readonly figures = new Array<number>(8 * 4).fill(0)
  private readonly reflectedDyes = new Array<number>(8 * 3).fill(0)
  private readonly reflectedPose = new Array<number>(8 * 12).fill(0)
  private readonly poseMask = new Uint8Array(8)
  private reflectedLastFrame = 0
  private readonly quivers = new Array<number>(8).fill(0)
  private readonly sightWindow = new Vector4()
  private readonly sightBody = new Vector4()
  private readonly sightActors: GameSimulation['actors'] = []
  private readonly sightScale = new Array<number>(8).fill(0)
  private readonly sightFade = new Array<number>(8).fill(0)
  private readonly coverage?: WebGL2RenderingContext
  private opaqueMask?: boolean[]
  private rearCrossing = false
  private readonly cutHeight = new Array<number>(8).fill(-1)
  private readonly flinch = new Float64Array(8).fill(-1)
  private readonly blink = new Array<number>(8).fill(0)
  private readonly gaze = new Gaze()
  private readonly sizeAtDeath = new Array<number>(8).fill(1)
  private readonly sparks: Flare[] = []

  constructor(
    private scene: Scene,
    private game: GameSimulation,
    private horizon: Texture,
  ) {
    const gl = scene.getEngine().getRenderingCanvas()?.getContext('webgl2')
    if (gl?.getContextAttributes()?.antialias && gl.getParameter(gl.SAMPLES) > 1) this.coverage = gl
    this.spawn = { ...game.actors[0] }
    this.moon = moonDirection(this.spawn.yaw)
    this.right = Vector3.Cross(Vector3.Up(), this.moon).normalize()
    this.up = Vector3.Cross(this.moon, this.right).normalize()
    this.ao = ambientOcclusion(scene, game)
    this.target = new RenderTargetTexture('moon shadows', 1536, scene, {
      generateMipMaps: false,
      generateDepthBuffer: true,
      samplingMode: Texture.NEAREST_SAMPLINGMODE,
      doNotChangeAspectRatio: true,
    })
    this.target.renderList = []
    this.target.clearColor = new Color4(1, 1, 1, 1)
    this.target.renderParticles = false
    scene.customRenderTargets.push(this.target)
  }

  private texture(name: string) {
    let tex = this.maps.get(name)
    if (!tex) {
      tex = new Texture(
        media('/art/' + name + '.webp'),
        this.scene,
        false,
        true,
        Texture.TRILINEAR_SAMPLINGMODE,
      )
      tex.anisotropicFilteringLevel = 4
      this.maps.set(name, tex)
    }
    return tex
  }

  private shader(key: string, source: string, defines: string[]) {
    let fragmentSource = source
    if (key === 'wall') fragmentSource = source.replace('/* ASHLAR */', ashlar)
    if (key === 'wood') fragmentSource = source.replace('/* YEW */', yew)
    if (key === 'skin') fragmentSource = source.replace('/* EYES */', eyes)
    const mat = new ShaderMaterial(
      key,
      this.scene,
      { vertexSource, fragmentSource },
      {
        attributes: ['position', 'normal', 'uv', ...(key === 'wall' ? ['fixtures'] : [])],
        uniforms:
          source === depth
            ? [...shadowUniforms]
            : [
                ...shadowUniforms,
                'viewProjection',
                'cameraPosition',
                'emitters',
                'radiance',
                'figures',
                ...(key === 'paving' ? ['reflectedDyes', 'reflectedPose'] : []),
                ...(key === 'cloak' ? ['quivers'] : []),
                'sightWindow',
                'sightScale',
                ...(defines.includes('SIGHT_COVERAGE') ? ['sightFade'] : ['sightBody']),
                ...(key === 'skin' ? ['blink', 'glance'] : []),
                ...(defines.includes('CLOTH') ? ['freeFabric'] : []),
                'focusAxis',
                ...(key === 'wall' ? ['lampCount', 'mount'] : []),
                'haze',
                ...(reflectsSky(key) ? ['skyFrame'] : []),
              ],
        samplers:
          source === depth
            ? ['albedo']
            : [
                'albedo',
                'moonDepth',
                'ambientMap',
                ...(reflectsSky(key) ? ['skyImage'] : []),
                ...(key === 'paving' || key === 'wall' ? ['masonry'] : []),
              ],
        defines,
      },
    )
    mat.setVector3('moon', this.moon)
    mat.setVector3('rightAxis', this.right)
    mat.setVector3('upAxis', this.up)
    this.materials.set(key, mat)
    return mat
  }

  /** Use only the existing MSAA samples, during the affected opaque draws.
   * Alpha drives sample coverage, never the canvas' compositing alpha. */
  private bindCoverage(mat: ShaderMaterial, gl: WebGL2RenderingContext) {
    const engine = this.scene.getEngine()
    let previousMask: boolean[] | undefined
    let alreadyEnabled = false
    mat.onBindObservable.add(() => {
      if (!this.rearCrossing || previousMask) return
      if (engine.currentRenderPassId !== this.scene.activeCamera?.renderPassId) {
        this.opaqueMask = undefined
        return
      }
      // These opaque batches share the default write state. Query it once
      // per crossing frame. Never reuse a nonstandard mask or coverage mode.
      if (!engine.getColorWrite()) this.opaqueMask = undefined
      if (this.opaqueMask) {
        previousMask = this.opaqueMask
        alreadyEnabled = false
      } else {
        const mask: boolean[] | null = gl.getParameter(gl.COLOR_WRITEMASK)
        if (!mask) return
        alreadyEnabled = gl.isEnabled(gl.SAMPLE_ALPHA_TO_COVERAGE)
        if (!alreadyEnabled && engine.getColorWrite() && mask.every(Boolean)) this.opaqueMask = mask
        previousMask = mask
      }
      if (previousMask[3]) gl.colorMask(previousMask[0], previousMask[1], previousMask[2], false)
      if (!alreadyEnabled) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE)
    })
    const restore = () => {
      if (!previousMask) return
      if (!alreadyEnabled) gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE)
      if (previousMask[3]) gl.colorMask(previousMask[0], previousMask[1], previousMask[2], true)
      previousMask = undefined
    }
    mat.onUnBindObservable.add(restore)
    mat.onDisposeObservable.add(restore)
  }

  // Hands and weapons share the courtyard probes even though their
  // projection has a dedicated depth slice. Lighting owns both textures.
  bindWeaponSky(mat: ShaderMaterial) {
    mat.setTexture('ambientMap', this.ao)
    mat.setTexture('skyImage', this.horizon)
    mat.setArray4('skyFrame', [...skyFrame])
  }

  surface(finish: Finish) {
    const found = this.materials.get(finish)
    if (found) return found
    // The moving ribbons share the cloth program and texture. A material
    // uniform distinguishes them from the rigid collar and the hood lining.
    const kind = finish === 'scarf' || finish === 'wrap' ? 'cloth' : finish
    const defines = kind === 'banner' ? ['BANNER', 'CLOTH'] : [kind.toUpperCase()]
    const actor = ['cloth', 'cloak', 'leather', 'skin', 'quiver', 'brass', 'iron', 'wood'].includes(kind)
    if (actor && this.coverage) defines.push('SIGHT_COVERAGE')
    const mat = this.shader(finish, surface, defines)
    if (defines.includes('CLOTH')) mat.setFloat('freeFabric', finish === 'scarf' ? 1 : 0)
    if (actor && this.coverage) this.bindCoverage(mat, this.coverage)
    mat.setTexture('albedo', this.texture(textures[finish]))
    mat.setTexture('moonDepth', this.target)
    mat.setTexture('ambientMap', this.ao)
    if (finish === 'wall') {
      const { width, height, rise, emitterDepth } = lampMount
      mat.setArray4('mount', [width / 2, height / 2, rise, emitterDepth])
    }
    if (finish === 'paving' || finish === 'wall') mat.setTexture('masonry', this.texture('masonry'))
    if (reflectsSky(finish)) {
      mat.setTexture('skyImage', this.horizon)
      mat.setArray4('skyFrame', [...skyFrame])
    }
    mat.setColor3('haze', this.scene.fogColor)
    mat.backFaceCulling = !(
      finish === 'ivy' ||
      finish === 'foliage' ||
      finish === 'cloak' ||
      kind === 'cloth' ||
      finish === 'leaf' ||
      finish === 'banner'
    )
    return mat
  }

  cast(mesh: Mesh) {
    const name = mesh.material?.name
    const special = name === 'ivy' || name === 'banner' || name === 'foliage'
    const key = special ? 'depth ' + name : 'depth'
    const pass =
      this.materials.get(key) ?? this.shader(key, depth, special ? ['DEPTH', name.toUpperCase()] : ['DEPTH'])
    if (name === 'ivy' || name === 'foliage') pass.setTexture('albedo', this.texture(textures[name]))
    pass.backFaceCulling = false
    this.target.renderList!.push(mesh)
    this.target.setMaterialForRendering(mesh, pass)
  }

  event(e: GameEvent) {
    if (e.type !== 'impact' && e.type !== 'hurt' && e.type !== 'level') return
    const source = e.hit ?? e
    if (distanceSq(source, this.game.actors[0]) > 144) return
    if (e.type === 'hurt' && (e.armorLost ?? 0) < (e.value ?? 1))
      this.flinch[e.actor] = this.game.time
    if (this.sparks.length >= 12) this.sparks.shift()
    this.sparks.push({
      x: source.x,
      y: source.y ?? 1.15,
      z: source.z,
      born: this.game.time,
      shield: !!e.armorLost,
      finisher: e.type === 'hurt' && !!e.lethal && !e.armorLost,
      energy: e.type === 'impact' ? 0.8 : e.armorBroken ? 3.2 : e.type === 'level' ? 2.5 : 1.48,
    })
  }

  /** Match the bow's first valid target. Keep the optical ray unpadded and
   * use the interpolated pose of each visible actor for its silhouette. */
  private updateSight(pose: GameSimulation['actors']) {
    const eye = this.scene.activeCamera?.position
    const player = this.game.actors[0]
    const axis = this.focus
    const dir = forward(player.yaw)
    const horizontal = Math.cos(player.pitch)
    axis.set(horizontal * dir.x, Math.sin(player.pitch), horizontal * dir.z)
    this.sightWindow.set(0, 0, 0, 0)
    this.sightBody.set(0, 0, 0, 0)
    this.sightScale.fill(0)
    this.sightFade.fill(0)
    this.sightScale[player.id] = 1
    this.opaqueMask = undefined
    this.rearCrossing = false
    if (!eye || !player.hp) return
    const bow = muzzle(player)
    this.sightActors.length = 0
    for (const a of pose) {
      if (aimCandidate(bow, dir, a)) this.sightActors.push(a)
    }
    const reach = VISION + Math.sqrt(distanceSq(player, eye)) + WALL_HEIGHT
    const end = { x: eye.x + axis.x * reach, y: eye.y + axis.y * reach, z: eye.z + axis.z * reach }
    const { maze } = this.game
    const hit = sweep(maze, eye, end, this.sightActors, player.id, 0)
    const target = hit?.actor
    if (
      !target ||
      distanceSq(player, target) >= VISION * VISION ||
      !hasLineOfSight(maze, player, target) ||
      !hasLineOfSight(maze, eye, target)
    )
      return

    // Closest point on the vertical capsule spine to the optical axis.
    // Shrink continuously at a grazing hit. Even point-blank targets leave
    // at most a 1.8 degree opening around the centre of the reticle.
    const x = target.x - eye.x,
      z = target.z - eye.z
    const t = (x * axis.x + z * axis.z) / (horizontal * horizontal)
    const y = clamp(eye.y + t * axis.y, target.radius, target.height - target.radius) - eye.y
    const along = x * axis.x + y * axis.y + z * axis.z
    const miss = Math.sqrt(Math.max(0, x * x + y * y + z * z - along * along))
    const dx = hit.point.x - eye.x,
      dy = hit.point.y - eye.y,
      dz = hit.point.z - eye.z
    const radius = Math.min(0.032 * Math.hypot(dx, dy, dz), 0.8 * Math.max(0, target.radius - miss))
    this.sightWindow.set(dx, dy, dz, radius * radius)

    // A runner between the eye and the player's back can cross the
    // reticle while being ineligible for this shot. Only clear a small
    // central patch when their entire capsule is behind the player.
    if ((target.x - player.x) * dir.x + (target.z - player.z) * dir.z <= 0) return
    for (const a of pose) {
      if (!a.hp || !a.id || aimCandidate(bow, dir, a)) continue
      const behind = (player.x - a.x) * dir.x + (player.z - a.z) * dir.z
      if (behind <= player.radius + a.radius) continue
      const ex = a.x - eye.x,
        ez = a.z - eye.z
      const depth = ex * dir.x + ez * dir.z
      const lateral = Math.abs(ex * dir.z - ez * dir.x)
      const side = a.radius - lateral
      if (depth <= 0 || lateral >= 2 * a.radius) continue
      if (!hasLineOfSight(maze, player, a) || !hasLineOfSight(maze, eye, a)) continue
      // The runner's arms and bow enter the field before its capsule. Start
      // easing the foreground away early, but only for an actual forward hit.
      // Factor in apparent height and the ray passing over the runner's head.
      // This controls sample coverage, not the radius of the clear aperture.
      if (this.coverage) {
        const h = eye.y + (depth * axis.y) / horizontal
        const height = ease((a.height / depth - 0.48) / 0.56)
        const overlap = Math.min(
          (2 - lateral / a.radius) / 1.48,
          (Math.min(h, a.height - h) / a.radius + 0.65) / 1.25,
          depth / a.radius,
          (behind - player.radius - a.radius) / a.radius,
          radius / (0.31 * target.radius),
        )
        this.sightFade[a.id] = height * ease(overlap)
        if (this.sightFade[a.id] > 0) this.rearCrossing = true
      }
      if (side <= 0) continue
      // Grow and close with the moving silhouette, without keeping a stale
      // opening when the runner crosses a wall or moves in front of the bow.
      const margin = Math.min(side, depth, behind - player.radius - a.radius)
      this.sightScale[a.id] = 0.6 * ease(margin / (0.34 * a.radius))
      this.rearCrossing = true
    }
    if (!this.coverage && this.rearCrossing) {
      // Without multisampling the centre patch alone can show nothing
      // but a few pixels of scarf. Extend it up and down *inside* the
      // target's chest and head. Suppress this as aim grazes the body.
      const scale = target.scale
      // Anchor to the optical axis so a shrinking inset cannot separate
      // from the central opening. The shader's 0.23 m half-length plus
      // 0.166 m radius must fit between that point and the capsule skin.
      const h = t * axis.y
      const lateral = Math.abs(x * dir.z - z * dir.x)
      const spare = target.radius - Math.hypot(lateral, h - y)
      const weight = ease(1 - Math.abs((h + eye.y) / scale - 1.36) / 0.39) * ease(1 - lateral / (0.2 * scale))
      const inset = clamp(spare / 0.396, 0, scale * weight)
      if (inset > 0) this.sightBody.set(t * axis.x, h, t * axis.z, inset)
    }
  }

  // First-person weapons live in camera space. Test the moon's path over
  // the parapet at hand height, allowing the hands and bow to straddle a
  // penumbra rather than switching the entire view model on the same pixel.
  private handLight(p: GameSimulation['actors'][number]) {
    const reach = WALL_HEIGHT / this.moon.y
    const probe = { x: p.x, z: p.z }
    let visible = 0
    for (let i = -2; i <= 2; i++) {
      const offset = 0.111 * i * p.scale
      probe.x = p.x + offset * this.right.x
      probe.z = p.z + offset * this.right.z
      const t = wallFraction(this.game.maze, probe, this.moon.x * reach, this.moon.z * reach)
      const shade = WALL_HEIGHT * (1 - Math.min(t, 1))
      visible += ease((1.9 - shade / p.scale) / 1.1)
    }
    this.handSun = visible / 5
  }

  // The rig has already solved each planted ankle against the wall and
  // interpolated the neck. Keep those exact positions for this frame only.
  reflectStep(id: number, side: number, ankle: Vec3) {
    const i = id * 12 + (side < 0 ? 4 : 8)
    this.reflectedPose[i] = ankle.x
    this.reflectedPose[i + 1] = ankle.y
    this.reflectedPose[i + 2] = ankle.z
    this.poseMask[id] |= side < 0 ? 1 : 2
  }

  reflectNeck(id: number, collar: Vec3, scale: number) {
    const i = id * 12
    this.reflectedPose[i] = collar.x
    this.reflectedPose[i + 1] = collar.y
    this.reflectedPose[i + 2] = collar.z
    this.reflectedPose[i + 3] = scale
    this.poseMask[id] |= 4
  }

  update(pose: GameSimulation['actors'], tip?: Vec3, firstPerson = true) {
    const p = this.game.actors[0],
      t = this.game.time
    this.origin.set(p.x, 1.45, p.z)
    for (const axis of [this.right, this.up]) {
      const coord = (Vector3.Dot(axis, this.origin) * 1536) / 34
      this.origin.addInPlace(axis.scale(((Math.round(coord) - coord) * 34) / 1536))
    }
    this.locations.fill(0)
    this.radiance.fill(0)
    this.updateSight(pose)
    this.gaze.update(pose, this.game.maze, t)
    const eye = this.scene.activeCamera?.position
    this.reflectedDyes.fill(0)
    let reflectedThisFrame = 0
    for (const a of pose) {
      const sinceHit = t - this.flinch[a.id]
      const reflex = ease(sinceHit / .04) * (1 - ease((sinceHit - .045) / .13))
      this.blink[a.id] = a.hp ? Math.max(blinkAt(a.id, t), reflex * .94) : 1
      if (a.hp) this.sizeAtDeath[a.id] = a.scale
      const age = RESPAWN - a.respawn
      this.cutHeight[a.id] = a.hp || age < 0.43 ? -1 : this.sizeAtDeath[a.id] * ((age - 0.43) * 3.44 - 0.11)
      this.figures[a.id * 4] = a.x
      this.figures[a.id * 4 + 1] = a.hp ? a.scale : 0
      this.figures[a.id * 4 + 2] = a.z
      this.figures[a.id * 4 + 3] = a.yaw
      // A fall may continue an existing reflection until the last fold
      // dissolves. Never acquire a new one after death or around a corner.
      // The mask preserves visibility only, never a previous body pose.
      const slot = a.id * 12
      const bit = 1 << a.id
      const falling = !!(this.reflectedLastFrame & bit) && age >= 0 && age < .82
      if (this.poseMask[a.id] === 7 && (a.hp || falling) && eye && distanceSq(eye, a) < 14 * 14 &&
          (!a.id || hasLineOfSight(this.game.maze, pose[0], a)) && hasLineOfSight(this.game.maze, eye, a)) {
        reflectedThisFrame |= bit
        this.reflectedPose[slot + 7] = Math.sin(a.yaw)
        this.reflectedPose[slot + 11] = Math.cos(a.yaw)
        const dye = scarves[a.id]
        this.reflectedDyes[a.id * 3] = ((dye >> 16) / 255) ** 2
        this.reflectedDyes[a.id * 3 + 1] = (((dye >> 8) & 255) / 255) ** 2
        this.reflectedDyes[a.id * 3 + 2] = ((dye & 255) / 255) ** 2
      } else this.reflectedPose.fill(0, slot, slot + 12)
      this.poseMask[a.id] = 0
      this.quivers[a.id] = Number(a.hp > 0 && a.role === 'archer')
    }
    this.reflectedLastFrame = reflectedThisFrame
    if (firstPerson) {
      this.handLight(pose[0])
      this.handLamps.fill(0)
      this.handColors.fill(0)
    }
    let cursor = 0, beacon = 0
    const add = (loc: Vec3, range: number, r: number, g: number, b: number) => {
      const i = cursor++
      this.locations[i * 4] = loc.x
      this.locations[i * 4 + 1] = loc.y
      this.locations[i * 4 + 2] = loc.z
      this.locations[i * 4 + 3] = 1 / (range * range)
      const fade = Math.max(0, 1 - distanceSq(p, loc) / 196)
      this.radiance[i * 3] = r * fade
      this.radiance[i * 3 + 1] = g * fade
      this.radiance[i * 3 + 2] = b * fade
      // The first-person model sees the same local light sources as the
      // courtyard, including the changing colour of nearby relics.
      if (
        firstPerson &&
        distanceSq(pose[0], loc) < (range + 1.4) ** 2 &&
        hasLineOfSight(this.game.maze, pose[0], loc)
      ) {
        this.handLamps[beacon * 4] = loc.x
        this.handLamps[beacon * 4 + 1] = loc.y
        this.handLamps[beacon * 4 + 2] = loc.z
        this.handLamps[beacon * 4 + 3] = 1 / (range * range)
        this.handColors[beacon * 3] = r * fade
        this.handColors[beacon * 3 + 1] = g * fade
        this.handColors[beacon * 3 + 2] = b * fade
        beacon++
      }
    }
    const colored = (position: Vec3, range: number, rgb: number, strength: number) => {
      add(
        position,
        range,
        strength * ((rgb >> 16) / 255) ** 2,
        strength * (((rgb >> 8) & 255) / 255) ** 2,
        strength * ((rgb & 255) / 255) ** 2,
      )
    }
    const closest = <T extends { x: number; z: number }>(items: T[], n: number) =>
      items
        .filter((a) => distanceSq(a, p) < 196)
        .sort((a, b) => distanceSq(a, p) - distanceSq(b, p))
        .slice(0, n)
    for (const a of closest(this.lamps, 5)) {
      const f = 1 + 0.045 * Math.sin(t * 11 + a.z) + 0.025 * Math.cos(t * 17 + a.x)
      add(a, 4.6, 10 * f, 3.32 * f, 0.66 * f)
    }
    this.materials.get('wall')?.setInt('lampCount', cursor)
    for (const a of closest(this.game.orbs, 2)) {
      colored(orbPose(a, t), 2.7, parseInt(POWERS[a.kind].color.slice(1), 16), 3)
    }
    for (const c of closest(this.game.crystals, 3)) {
      const cut = crystalPose(c, t)
      if (cut.scale > 0) colored(cut, 1.42 + 0.43 * cut.scale, cut.color, 2.15 * cut.scale)
    }
    // Keep the arrowhead and nearby impact lighting in the same linear
    // exposure as the lanterns. Brightness falls off with distance and age.
    if (tip && p.charge > 0 && hasLineOfSight(this.game.maze, p, tip)) {
      const power = (p.charge / MAX_CHARGE) ** 3 * (1 + 0.06 * Math.sin(t * 21))
      add(tip, 1.55, 1.85 * power, (p.claw ? 0.17 : 0.89) * power, 0.12 * power)
    }
    while (this.sparks.length && t - this.sparks[0].born > 0.24) this.sparks.shift()
    for (const spark of closest(this.sparks, 2)) {
      if (!hasLineOfSight(this.game.maze, p, spark)) continue
      // Let the finishing embers cast a wider, longer pool on the wet
      // stones. Keep a single contact source, including on shield breaks.
      const tail = 1 - (t - spark.born) / 0.24
      const gain = spark.energy * tail * tail * (spark.finisher ? 1.45 : tail)
      if (spark.shield) add(spark, 2.32, 0.03 * gain, 1.91 * gain, 1.53 * gain)
      else add(spark, spark.finisher ? 2.8 : 1.88, 1.94 * gain, 0.69 * gain, 0.12 * gain)
    }
    for (const [key, mat] of this.materials) {
      mat.setVector3('shadowOrigin', this.origin)
      mat.setFloat('seconds', t)
      mat.setFloats('cutHeight', this.cutHeight)
      if (key.startsWith('depth')) continue
      mat.setArray4('emitters', this.locations)
      mat.setVector4('sightWindow', this.sightWindow)
      mat.setFloats('sightScale', this.sightScale)
      if (this.coverage && mat.options.defines?.includes('SIGHT_COVERAGE'))
        mat.setFloats('sightFade', this.sightFade)
      if (!this.coverage) mat.setVector4('sightBody', this.sightBody)
      if (key === 'skin') {
        mat.setFloats('blink', this.blink)
        mat.setArray4('glance', this.gaze.data)
      }
      if (key === 'paving') {
        mat.setArray3('reflectedDyes', this.reflectedDyes)
        mat.setArray4('reflectedPose', this.reflectedPose)
      }
      if (key === 'cloak') mat.setFloats('quivers', this.quivers)
      mat.setVector3('focusAxis', this.focus)
      mat.setArray3('radiance', this.radiance)
      if (key === 'paving' || key === 'wall' || key === 'cloak') mat.setArray4('figures', this.figures)
    }
  }
}
