import { Constants } from '@babylonjs/core/Engines/constants'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import type { Vec3 } from '../core/types'

export const MAX_STROKES = 16
export const ARC_STEPS = 24
const stripSize = (ARC_STEPS + 1) * 2
const bands = MAX_STROKES * 2

const vertexSource = `
precision highp float;
attribute vec3 position;
attribute vec4 color;
uniform mat4 viewProjection, projection;
varying vec4 stroke;
void main(){
  stroke = color;
  if(color.w >= 2. && color.w < 4.){
    // Same lens and depth slice as the actual near weapon. Keep the
    // ribbon slightly behind the steel when both occupy the same pixel.
    stroke.x *= .90; // retain the bright leading edge right up to the tip
    stroke.w -= 2.;
    vec2 lens = vec2(projection[0].x / projection[1].y, 1.) * 1.34;
    gl_Position = vec4(position.xy * lens, -.84 * position.z - .015, position.z);
  } else gl_Position = viewProjection * vec4(position,1.);
}`

const fragmentSource = `
precision highp float;
varying vec4 stroke;
void main(){
  float u = stroke.x;
  float v = stroke.y;
  float wave = .05*sin(10.*u+v*6.)+.016*sin(36.*u+v*9.);
  float fold = v + wave*(1.-u);
  float silk = pow(.5+.5*sin(fold*43.+2.*sin(u*9.)),4.);
  float streak = exp(-28.*abs(fold-.29)) + .4*exp(-46.*abs(fold-.60));
  vec3 ink = mix(vec3(.065,.58,1.),vec3(1.,.115,.018),mod(floor(stroke.w+.5),2.));
  if(stroke.w>3.5) {
    // The blade leaves a bright fine reflective edge. Below it, scatter
    // only on thin folds of the air sheet joining steel and shock front.
    float head=smoothstep(.03,.62,u)*(1.-smoothstep(.91,1.,u));
    float wisp=sin(18.*u+5.*v+4.*fold);
    float vein=exp2(-77.*abs(v-.39-.29*wisp));
    float curl=exp2(-19.*abs(u-.88+.12*sin(v*3.2)));
    float air=.067+.25*silk+.3*vein+.52*curl+.27*exp2(-90.*abs(v-.51+.31*sin(4.*u)));
    float sheen=.12+.29*silk+1.05*exp2(-12.*v);
    float intensity=stroke.w>5.5 ? sheen*(1.-smoothstep(.24,1.,v)) : air;
    vec3 light=mix(ink,vec3(1.),.22+.38*exp2(-24.*v));
    gl_FragColor=vec4(light,head*intensity*stroke.z);
    return;
  }
  vec3 light = ink*(.35*exp(-4.*v)+.2*silk+.31*streak);
  light += mix(ink,vec3(1.),.73)*.96*exp(-19.*v);
  float vanish = (1.-smoothstep(.42,1.,v))*smoothstep(.0,.37,u)*(1.-smoothstep(.83,1.,u));
  gl_FragColor = vec4(light,vanish*stroke.z);
}`

// The solid tip and the luminous wash sample exactly the same wall-clipped
// edge. Copying it into one reusable strip also covers low frame rate swings
// where the wrist traverses most of its arc between two frames.
export class BladeWake {
  private readonly mesh: Mesh
  private readonly xyz = new Float32Array(bands * stripSize * 3)
  private readonly params = new Float32Array(bands * stripSize * 4)
  private count = 0
  private last = 0

  constructor(scene: Scene) {
    const data = new VertexData()
    data.positions = this.xyz
    data.colors = this.params
    const indices = []
    for (let i = 0; i < bands; i++) {
      for (let step = 0; step < ARC_STEPS; step++) {
        const v = i * stripSize + step * 2
        indices.push(v, v + 1, v + 2, v + 2, v + 1, v + 3)
      }
    }
    data.indices = indices
    this.mesh = new Mesh('blade wake', scene)
    data.applyToMesh(this.mesh, true)
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.doNotSyncBoundingInfo = true
    this.mesh.isPickable = false
    const mat = new ShaderMaterial('blade wake', scene, { vertexSource, fragmentSource }, {
      attributes: ['position', 'color'], uniforms: ['viewProjection', 'projection'], needAlphaBlending: true,
    })
    mat.disableDepthWrite = true
    mat.backFaceCulling = false
    mat.alphaMode = Constants.ALPHA_ADD
    this.mesh.material = mat
    this.mesh.setEnabled(false)
  }

  edge(step: number, p: Vec3, strength: number, claw: boolean, span: number, bladeBase?: Vec3,
    layer?: 'wind' | 'steel') {
    const u = step / ARC_STEPS
    const v = this.count * stripSize + step * 2
    const width = Math.sin(Math.PI * u) * span
    for (let k = 0; k < 2; k++) {
      const i = (v + k) * 3
      const point = k && bladeBase ? bladeBase : p
      this.xyz[i] = point.x
      this.xyz[i + 1] = point.y + k * width
      this.xyz[i + 2] = point.z
      const j = (v + k) * 4
      this.params[j] = u
      this.params[j + 1] = k
      this.params[j + 2] = strength
      this.params[j + 3] = (claw ? 1 : 0) + (layer === 'steel' ? 6 : layer === 'wind' ? 4 : bladeBase ? 2 : 0)
    }
    if (step === ARC_STEPS) this.count++
  }

  flush() {
    this.mesh.setEnabled(this.count > 0)
    if (!this.count) return
    // Keep one global submesh. Shrinking its index range changes Babylon's
    // transparent sorting to require a per-submesh bounding sphere.
    if (this.count < this.last) this.xyz.fill(0, this.count * stripSize * 3, this.last * stripSize * 3)
    this.mesh.updateVerticesData('position', this.xyz)
    this.mesh.updateVerticesData('color', this.params)
    this.last = this.count
    this.count = 0
  }
}
