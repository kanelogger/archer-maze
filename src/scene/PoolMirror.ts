import type { Scene } from '@babylonjs/core/scene'
import type { Mesh } from '@babylonjs/core/Meshes/mesh'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { MirrorTexture } from '@babylonjs/core/Materials/Textures/mirrorTexture'
import { Color4 } from '@babylonjs/core/Maths/math.color'
import { Vector4 } from '@babylonjs/core/Maths/math.vector'
import { Plane } from '@babylonjs/core/Maths/math.plane'

const limit = 1536
const pixels = limit * 864

// The same memory ceiling applies to square viewports, widescreen monitors
// and exported photos. RGBA8 + mipmaps + 32-bit depth is at most 12 MiB.
export function poolSize(width: number, height: number, live = false) {
  const w = Math.max(1, width), h = Math.max(1, height)
  const cap = live ? 768 : limit
  const ratio = Math.min(live ? .35 : .57, cap / Math.max(w, h), Math.sqrt((live ? pixels / 4 : pixels) / (w * h)))
  return { width: Math.max(1, Math.floor(w * ratio)), height: Math.max(1, Math.floor(h * ratio)) }
}

/** One planar pass for photography or the high-quality live camera. It reuses the current opaque
 * skinning, cloth, architecture and light buffers. Nothing in the pass can
 * sample the texture it writes. Transparent effects keep their own shading. */
export class PoolMirror {
  actors = 0
  private readonly materials = new Set<ShaderMaterial>()
  private readonly frame = new Vector4(1, 1, 0, 0)
  private receiver?: ShaderMaterial
  private failed = false
  private active = true
  get enabled() { return this.active && !this.failed }
  get drawing() { return this.target.onBeforeRenderObservable }

  // Detach the target completely on a lower tier. Keep the shaders, mask and
  // texture together so a manual return to high cannot reveal stale geometry.
  setReduced(reduced:boolean) {
    if(this.live===reduced)return
    this.live=reduced
    this.frame.x=0
  }

  setActive(scene: Scene, active: boolean) {
    if (this.failed || active === this.active) return
    this.active = active
    if (active) {
      scene.customRenderTargets.push(this.target)
      this.receiver?.setTexture('poolImage', this.target)
    } else {
      const index = scene.customRenderTargets.indexOf(this.target)
      if (index >= 0) scene.customRenderTargets.splice(index, 1)
      this.frame.set(1, 1, 0, 0)
      this.receiver?.setTexture('poolImage', this.fallback)
    }
  }

  static create(scene: Scene, gl: Pick<WebGL2RenderingContext, 'isContextLost'>, fallback: Texture, live = false) {
    const engine = scene.getEngine(), caps = engine.getCaps()
    if (typeof gl.isContextLost !== 'function' || gl.isContextLost() || caps.maxTextureSize < limit || caps.maxRenderTextureSize < limit ||
        caps.maxTexturesImageUnits < 10) return
    const size = poolSize(engine.getRenderWidth(true), engine.getRenderHeight(true), live)
    let target: MirrorTexture | undefined
    try {
      target = new MirrorTexture('paving reflection', size, scene, true, undefined, Texture.TRILINEAR_SAMPLINGMODE)
      if (!target.getInternalTexture()?.isReady) {
        target.dispose()
        return
      }
      return new PoolMirror(scene, target, fallback, live)
    } catch (error) {
      target?.dispose()
      console.warn('Using the courtyard reflection probes', error)
    }
  }

  private constructor(scene: Scene, private target: MirrorTexture, private fallback: Texture, private live: boolean) {
    target.mirrorPlane = new Plane(0, -1, 0, 0)
    target.renderList = []
    target.wrapU = target.wrapV = Texture.CLAMP_ADDRESSMODE
    target.clearColor = new Color4(0, 0, 0, 0)
    target.renderParticles = false
    // The moon map is earlier in this list. Glow and the main view render
    // afterwards. Scene disposal owns this target and its observers.
    scene.customRenderTargets.push(target)
    scene.onBeforeRenderObservable.add(() => this.update(scene))
    target.onBeforeRenderObservable.add(() => {
      for (const m of this.materials) {
        m.setFloat('poolPass', 1)
        m.setInt('poolActors', this.actors)
      }
    })
    target.onAfterRenderObservable.add(() => {
      for (const m of this.materials) m.setFloat('poolPass', 0)
    })
  }

  private update(scene: Scene) {
    if (!this.enabled) return
    const engine = scene.getEngine()
    const w = engine.getRenderWidth(true), h = engine.getRenderHeight(true)
    if (!w || !h) return
    if (w !== this.frame.x || h !== this.frame.y) {
      const size = poolSize(w, h, this.live)
      try {
        if (size.width !== this.target.getRenderWidth() || size.height !== this.target.getRenderHeight())
          this.target.resize(size)
        if (!this.target.getInternalTexture()?.isReady) throw Error('Mirror surface unavailable')
      } catch (error) {
        // Keep a valid sampler bound even after a failed photo resize.
        // The zero enable flag restores the original ray/grid solution.
        this.failed = true
        this.frame.set(1, 1, 0, 0)
        this.receiver?.setTexture('poolImage', this.fallback)
        this.target.dispose()
        console.warn('Using the courtyard reflection probes', error)
        return
      }
    }
    const fov = scene.activeCamera?.fov ?? 1.18
    this.frame.set(w, h, .5 * this.target.getRenderHeight() / Math.tan(fov * .5), 1)
  }

  bind(receiver: ShaderMaterial) {
    this.receiver = receiver
    receiver.setTexture('poolImage', this.enabled ? this.target : this.fallback)
    receiver.setVector4('poolFrame', this.frame)
  }

  include(mesh: Mesh) {
    const material = mesh.material
    // Only surface shader variants write linear light and height. The
    // lantern glass uses its own shader and has an analytic wick reflection.
    if (!(material instanceof ShaderMaterial) || !material.options.defines?.includes('PLANAR') ||
        material === this.receiver || material.options.defines.includes('PAVING')) return
    if (!this.materials.has(material)) {
      material.setFloat('poolPass', 0)
      material.setInt('poolActors', 0)
      this.materials.add(material)
    }
    this.target.renderList!.push(mesh)
  }
}
