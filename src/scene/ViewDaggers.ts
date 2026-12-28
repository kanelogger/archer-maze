import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Matrix, Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { STILL_HANDS } from './Footwork'
import { clamp } from '../core/math'
import type { Actor } from '../core/types'
import { media } from '../media'
import type { Lighting } from './Lighting'
import weaponLight from './glsl/weapon.glsl?raw'
import { closedGrip } from './ViewBow'
import { bladeStroke } from './BladeStroke'

// Dedicated first-person dual-dagger view model sharing ViewBow's depth-slice
// projection and PBR lighting response. Zero external assets beyond the
// existing procedural/bundled leather & weave textures.
const vertexSource = `
precision highp float;
attribute vec3 position, normal;
attribute vec4 color, partInfo;
attribute vec2 uv;
uniform mat4 projection, poseL, poseR;
uniform vec3 gripL, gripR;
varying vec3 point, surface;
varying vec4 dye;
varying vec2 grain;
varying vec3 detail, hidePoint;
void main(){
  float isRight = step(0., partInfo.y);
  mat4 pose = isRight > .5 ? poseR : poseL;
  vec3 grip = isRight > .5 ? gripR : gripL;
  float w = partInfo.w;
  if(w > 0.) {
    float side = partInfo.y;
    float t = clamp((w - .001) / .999, 0., 1.);
    vec3 cuffWorld = grip + mat3(pose) * vec3(side * .076, -.144, -.154);
    vec3 cuffDir = normalize(mat3(pose) * vec3(side * .054, -.080, -.146));
    vec3 shoulder = vec3(side * .60, -.64, .26);
    vec3 ctrl = cuffWorld + cuffDir * .16;
    vec3 center = mix(mix(cuffWorld, ctrl, t), mix(ctrl, shoulder, t), t);
    vec3 axis = normalize(mix(ctrl - cuffWorld, shoulder - ctrl, t));
    vec3 upRef = abs(axis.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.);
    vec3 right = normalize(cross(upRef, axis));
    vec3 upAx = normalize(cross(axis, right));
    float ang = uv.x * 6.2831853;
    vec3 radial = right * sin(ang) + upAx * cos(ang);
    float fade = smoothstep(0., .16, t);
    float phaseA = ang * 4. + t * 6.5 + side * .6;
    float phaseB = ang * 3. - t * 9.5 + side * 1.1;
    float phaseC = t * 14. + ang * 2.;
    float wrinkle = (.0034 * cos(phaseA) + .0022 * cos(phaseB) + .0016 * cos(phaseC)) * fade;
    float r = mix(.051, .088, t) + wrinkle;
    vec3 tangentAng = right * cos(ang) - upAx * sin(ang);
    float dWdAng = (-.0136 * sin(phaseA) - .0066 * sin(phaseB) - .0032 * sin(phaseC)) * fade;
    float dWdT = (-.0221 * sin(phaseA) + .0209 * sin(phaseB) - .0224 * sin(phaseC)) * fade;
    float segLen = max(.2, length(shoulder - cuffWorld));
    point = center + radial * r;
    surface = normalize(radial - tangentAng * (dWdAng / max(.03, r)) * .85 - axis * (dWdT / segLen) * .85);
  } else {
    point = grip + mat3(pose) * position;
    surface = mat3(pose) * normal;
  }
  hidePoint = position * 8.3;
  grain = uv;
  dye = color;
  detail = vec3(partInfo.x, partInfo.z, partInfo.y);
  float invAspect = projection[0].x / projection[1].y;
  vec2 xy = point.xy * vec2(invAspect, 1.) * 1.34;
  gl_Position = vec4(xy, -.84 * point.z - .016, point.z);
}
`

const fragmentSource = `
precision highp float;
varying vec3 point, surface;
varying vec4 dye;
varying vec2 grain;
varying vec3 detail, hidePoint;
uniform mat4 view;
uniform vec3 moon;
uniform sampler2D hideTex, clothTex;
uniform float claw, slashGlow, slashSide;
${weaponLight}
void main(){
  vec3 v = normalize(-point);
  vec3 n = normalize(surface);
  if(dot(v, n) < 0.) n = -n;
  float finish = detail.x;
  float ao = detail.y;
  float hide = texture2D(hideTex, grain * vec2(2.2, 2.2)).g;
  float scuff = texture2D(hideTex, grain * vec2(4.7, 3.1) + vec2(.19, .37)).r;
  float weave = texture2D(clothTex, grain * vec2(2.4, 2.8)).g;
  vec3 base = dye.rgb;
  float metal = 0., rough = .55;
  float height = finish < .5 ? weave : .7 * hide + .3 * scuff;
  if(finish < .5) {
    base *= .5 + 1.45 * weave;
    rough = .88;
  } else if(finish < 1.5) {
    if(finish>1.1 && finish<1.35){
      // Rest-space grain hides the seams between fingertip UV charts.
      vec3 w=abs(normalize(cross(dFdx(hidePoint),dFdy(hidePoint))));
      w*=w;
      vec3 leather=texture2D(hideTex,hidePoint.yz).rgb*w.x
        +texture2D(hideTex,hidePoint.xz).rgb*w.y+texture2D(hideTex,hidePoint.xy).rgb*w.z;
      hide=leather.g;
      scuff=leather.r;
      height=.8*hide+.2*scuff;
      float hem=abs(abs(grain.x)-.044+.004*sin(17.*grain.y));
      float piping=1.-smoothstep(.003,.009+fwidth(hem),hem);
      float thread=.46+.46*sin(grain.y*149.+41.*hem);
      base=mix(base,vec3(.53,.392,.216),thread*piping*dye.a);
      height+=.097*piping*(1.+thread)*dye.a;
    }else if(finish>=1.35){
      // Double line of cross-stitching and a burnished centre panel.
      float axis=abs(grain.x-.5);
      float seam=abs(axis-.129-.016*sin(grain.y*8.));
      float pixel=fwidth(seam);
      float hem=1.-smoothstep(.004,.008+pixel,seam);
      float thread=smoothstep(-.55,.35,sin(grain.y*136.+seam*87.));
      base*=mix(.68,1.1,smoothstep(.12,.14,axis));
      base=mix(base,vec3(.63,.458,.294),.86*hem*thread);
      height+=.18*hem*(.3+thread);
    }
    float wear = smoothstep(.24, .55, scuff);
    base *= .48 + 1.68 * hide + .16 * wear;
    rough = clamp(mix(.74, .44, wear), .36, .92);
  } else if(finish < 2.5) {
    float polish = smoothstep(.15,.47,scuff+.17*hide);
    base *= mix(vec3(.44,.36,.30),vec3(.91,.91,1.),polish);
    metal = .88;
    rough = .51 - .24 * polish;
  } else if(finish < 3.5) {
    // Forged satin steel with subtle lengthwise polish streaks.
    float streak = texture2D(hideTex, vec2(grain.x * 1.4, grain.y * .18)).g;
    float bevel=abs(fract(grain.x*2.)-.5);
    float polished=smoothstep(.29,.42,bevel);
    float score=abs(bevel-.172-.007*sin(27.*grain.y));
    float fuller=(1.-smoothstep(.018,.048+fwidth(score),score))*smoothstep(.02,.16,grain.y)
      *(1.-smoothstep(.54,.81,grain.y));
    float sheen = .64 + .37*streak + .22*polished + .12*smoothstep(.2,.85,grain.y) - .35*fuller;
    height-=.39*fuller;
    base *= sheen;
    metal = .92;
    rough = clamp(.18 + .22 * scuff - .06 * smoothstep(.5, 1., grain.y), .14, .46);
  } else {
    // Tempered edge accent that ignites crimson under Sharp Claw.
    vec3 edgeCol = mix(vec3(.56, .88, 1.), vec3(1., .19, .08), claw);
    float grazing = pow(1. - sat(dot(n, v)), 2.5);
    float flare = slashGlow * step(0., detail.z * slashSide);
    float intensity = mix(.55 + .35 * flare, 1.05 + .45 * flare, claw);
    vec3 litEdge = edgeCol * intensity + vec3(.32) * grazing;
    gl_FragColor = vec4(clamp(litEdge, 0., 1.), 1.);
    return;
  }
  vec3 a = dFdx(point), b = dFdy(point);
  vec3 c = cross(b, n), d = cross(n, a);
  float det = dot(a, c);
  float relief = finish < .5 ? .00045 : finish < 1.5 ? .00065 : .00018;
  vec3 slope = dFdx(height) * c + dFdy(height) * d;
  n = normalize(max(abs(det), .00000001) * n - sign(det) * slope * relief);
  float grazing = pow(1. - sat(dot(n, v)), 3.);
  base = pow(clamp(base, 0., 1.), vec3(2.2));
  vec3 lit = lightWeapon(v, n, base, rough, metal);
  if(finish > 2.5 && finish < 3.5 && claw > .5) {
    lit += vec3(.52, .07, .02) * (.22 + .55 * grazing);
  }
  // Preserve the claw emission as the hand leaves a pool of light.
  lit *= 1.24 * ao;
  lit = pow(clamp((lit * (2.51 * lit + .03)) / (lit * (2.43 * lit + .59) + .14), 0., 1.), vec3(.454545));
  gl_FragColor = vec4(lit, 1.);
}
`

const FINISH_CLOTH = 0
const FINISH_LEATHER = 1
const FINISH_GLOVE = 1.22
const FINISH_BRACER = 1.42
const FINISH_BRASS = 2
const FINISH_STEEL = 3
const FINISH_EDGE = 4

interface Ring {
  p: V
  rx: number
  rz: number
  ao?: number
  color?: number
}

class DaggersGeometry {
  private positions: number[] = []
  private indices: number[] = []
  private colors: number[] = []
  private uvs: number[] = []
  private partInfo: number[] = []
  private seams: number[] = []

  private rgb(hex: number, gain = 1): [number, number, number] {
    return [
      (((hex >> 16) & 255) * gain) / 255,
      (((hex >> 8) & 255) * gain) / 255,
      ((hex & 255) * gain) / 255,
    ]
  }

  private loft(
    path: Ring[],
    sides: number,
    baseColor: number,
    finish: number,
    handSide: -1 | 1,
    hint = V.Right(),
    cap = true,
    sleeveAnchor = false,
  ) {
    let x = hint
    let length = 0
    const first = this.positions.length / 3
    for (let i = 0; i < path.length; i++) {
      const { p, rx, rz, ao = 1, color = baseColor } = path[i]
      if (i) length += V.Distance(p, path[i - 1].p)
      const dir = path[Math.min(path.length - 1, i + 1)].p
        .subtract(path[Math.max(0, i - 1)].p)
        .normalize()
      if (Math.abs(V.Dot(x, dir)) > 0.995) x = Math.abs(dir.y) < 0.8 ? V.Up() : V.Forward()
      const z = V.Cross(dir, x).normalize()
      x = V.Cross(z, dir).normalize()
      const start = this.positions.length / 3
      this.seams.push(start, start + sides)
      const [r, g, b] = this.rgb(color)
      const armWeight = sleeveAnchor && path.length > 1 ? 0.001 + 0.999 * (i / (path.length - 1)) : 0
      for (let j = 0; j <= sides; j++) {
        const a = (Math.PI * 2 * j) / sides
        const u = Math.sin(a) * rx
        const v = Math.cos(a) * rz
        this.positions.push(p.x + u * x.x + v * z.x, p.y + u * x.y + v * z.y, p.z + u * x.z + v * z.z)
        this.uvs.push(j / sides, length * 3.1)
        this.colors.push(r, g, b, 1)
        this.partInfo.push(finish, handSide, ao, armWeight)
        if (i && j) {
          const n = start + j
          this.indices.push(n - sides - 2, n - sides - 1, n - 1, n - sides - 1, n, n - 1)
        }
      }
    }
    if (!cap) return
    for (const end of [0, path.length - 1]) {
      const ring = first + end * (sides + 1)
      const idx = this.positions.length / 3
      const { p, ao = 0.8, color = baseColor } = path[end]
      const [r, g, b] = this.rgb(color, 0.85)
      this.positions.push(p.x, p.y, p.z)
      this.uvs.push(0.5, this.uvs[ring * 2 + 1])
      this.colors.push(r, g, b, 1)
      this.partInfo.push(finish, handSide, ao, 0)
      for (let j = 0; j < sides; j++) {
        const edge = ring + j
        if (end) this.indices.push(idx, edge, edge + 1)
        else this.indices.push(idx, edge + 1, edge)
      }
    }
  }

  private blade(handSide: -1 | 1) {
    // Double-edged curved assassin dagger blade with diamond spine and bright cutting edge.
    const stations: [number, number, number, number][] = [
      [0.025, 0.025, 0.0082, 0.82],
      [0.07, 0.0285, 0.0085, 0.96],
      [0.145, 0.0275, 0.0078, 1.0],
      [0.225, 0.0235, 0.0066, 1.03],
      [0.295, 0.0175, 0.0052, 1.06],
      [0.355, 0.0095, 0.0033, 1.1],
      [0.402, 0.0008, 0.0008, 1.14],
    ]
    const first = this.positions.length / 3
    for (let r = 0; r < stations.length; r++) {
      const [y, width, thick, shade] = stations[r]
      const curve = 0.013 * Math.sin((y / 0.402) * Math.PI)
      // Cross-section: front edge, right bevel, spine ridge, back edge, left bevel, spine ridge.
      const cross: [number, number, number, number, number][] = [
        [0, y, width + curve, 0xebf3fc, 1.0],
        [thick, y, curve * 0.35, 0x7e8a9c, 0.88],
        [0, y, -width * 0.78 + curve, 0xd8e5f4, 0.96],
        [-thick, y, curve * 0.35, 0x7e8a9c, 0.88],
      ]
      for (let j = 0; j < 4; j++) {
        const [x, py, z, hex, bevelAo] = cross[j]
        const [cr, cg, cb] = this.rgb(hex, shade)
        this.positions.push(x, py, z)
        this.uvs.push(j / 4, (y - 0.025) / 0.38)
        this.colors.push(cr, cg, cb, 1)
        this.partInfo.push(FINISH_STEEL, handSide, bevelAo, 0)
      }
      if (r > 0) {
        const base = first + r * 4
        const prev = base - 4
        for (let j = 0; j < 4; j++) {
          const next = (j + 1) % 4
          this.indices.push(prev + j, prev + next, base + j, prev + next, base + next, base + j)
        }
      }
    }
    // Thin glowing rune/edge filament hugging the leading edge for crisp readability & claw glow.
    const edgePath: Ring[] = []
    for (let i = 0; i <= 8; i++) {
      const u = i / 8
      const y = 0.042 + u * 0.356
      const width = 0.0265 * Math.pow(1 - u * u, 0.68) + 0.001
      const curve = 0.013 * Math.sin((y / 0.402) * Math.PI)
      edgePath.push({
        p: new V(0, y, width + curve + 0.0012),
        rx: 0.0018 * (1 - 0.45 * u),
        rz: 0.0024 * (1 - 0.45 * u),
      })
    }
    this.loft(edgePath, 6, 0x9de6ff, FINISH_EDGE, handSide, V.Right(), true)
  }

  private daggerAndHand(side: -1 | 1) {
    // 1. Pommel cap & brass collar
    this.loft(
      [
        { p: new V(0, -0.156, 0), rx: 0.004, rz: 0.004, ao: 0.72 },
        { p: new V(0, -0.144, 0), rx: 0.016, rz: 0.018, ao: 0.9 },
        { p: new V(0, -0.128, 0), rx: 0.021, rz: 0.022, ao: 1.0 },
        { p: new V(0, -0.114, 0), rx: 0.015, rz: 0.017, ao: 0.88 },
      ],
      10,
      0xc48b3b,
      FINISH_BRASS,
      side,
    )
    // 2. Leather-wrapped grip core + spiral leather cord
    this.loft(
      [
        { p: new V(0, -0.114, 0), rx: 0.0135, rz: 0.0165, ao: 0.78 },
        { p: new V(0, -0.056, 0), rx: 0.0145, rz: 0.018, ao: 0.88 },
        { p: new V(0, 0.004, 0), rx: 0.014, rz: 0.0175, ao: 0.82 },
      ],
      10,
      0x3a2018,
      FINISH_LEATHER,
      side,
    )
    const wrap: Ring[] = []
    for (let i = 0; i <= 54; i++) {
      const t = i / 54
      const theta = t * Math.PI * 10
      wrap.push({
        p: new V(Math.sin(theta) * 0.0155, -0.11 + t * 0.11, Math.cos(theta) * 0.019),
        rx: 0.0036,
        rz: 0.0036,
        ao: 0.96,
      })
    }
    this.loft(wrap, 5, 0x6b3b27, FINISH_LEATHER, side, V.Up(), false)
    // 3. Curved wing brass crossguard & ricasso ferrule
    this.loft(
      [
        { p: new V(0, 0.002, 0), rx: 0.018, rz: 0.022, ao: 0.82 },
        { p: new V(0, 0.016, 0), rx: 0.02, rz: 0.026, ao: 0.96 },
        { p: new V(0, 0.026, 0), rx: 0.016, rz: 0.028, ao: 0.92 },
      ],
      10,
      0xdca14c,
      FINISH_BRASS,
      side,
    )
    this.loft(
      [
        { p: new V(0, 0.028, -0.056), rx: 0.006, rz: 0.005, ao: 0.95 },
        { p: new V(0, 0.019, -0.032), rx: 0.01, rz: 0.009, ao: 1.0 },
        { p: new V(0, 0.014, 0), rx: 0.013, rz: 0.011, ao: 0.86 },
        { p: new V(0, 0.019, 0.034), rx: 0.01, rz: 0.009, ao: 1.0 },
        { p: new V(0, 0.031, 0.06), rx: 0.006, rz: 0.005, ao: 0.98 },
      ],
      8,
      0xe5ac53,
      FINISH_BRASS,
      side,
      V.Up(),
    )
    // 4. Forged steel blade
    this.blade(side)
    // The sculpted grip is appended from the same cached finger surface
    // after normal generation. The cuff overlaps the narrow wrist.
    const arm = (t: number, r: number, ao = 1): Ring => ({
      p: new V(side * (.054 + .028*t), -.067 - .085*t, -.043 - .125*t),
      rx: r, rz: r * 1.06, ao,
    })
    this.loft([
      arm(-.04,.028,.64), arm(0,.032,.74), arm(.045,.035,.84), arm(.063,.034,.71),
      arm(.107,.036,.83), arm(.21,.039), arm(.52,.044), arm(.83,.049),
      arm(.927,.051,.81), arm(.99,.053), arm(1.025,.05,.7),
    ], 26, 0x583729, FINISH_BRACER, side, V.Up())
    for (const [t, r] of [[.1,.038],[.92,.053]]) {
      this.loft([
        arm(t-.065,r-.004,.62),arm(t-.048,r,.82),arm(t+.048,r+.001),arm(t+.063,r-.003,.7),
      ], 26, 0x2d1916, FINISH_LEATHER, side, V.Up())
      for (const e of [-.044,.044]) {
        this.loft([
          arm(t+e-.006,r+.0008),arm(t+e,r+.002),arm(t+e+.006,r+.001),
        ], 26, 0xbc8541, FINISH_BRASS, side, V.Up(), false)
      }
    }
    const sleeveRings: Ring[] = []
    const sleeveSteps = 26
    for (let k = 0; k <= sleeveSteps; k++) {
      const t = k / sleeveSteps
      sleeveRings.push({
        p: new V(
          side * (0.072 + t * 0.148),
          -0.138 - t * 0.202,
          -0.146 - t * 0.314,
        ),
        rx: 0.044 + t * 0.038,
        rz: 0.046 + t * 0.038,
        ao: k === 0 ? 0.72 : 0.92 - 0.06 * t,
      })
    }
    this.loft(sleeveRings, 26, 0x263149, FINISH_CLOTH, side, V.Up(), false, true)
  }

  buffers() {
    this.daggerAndHand(-1)
    this.daggerAndHand(1)
    const normals: number[] = []
    VertexData.ComputeNormals(this.positions, this.indices, normals)
    for (let i = 0; i < this.seams.length; i += 2) {
      const a = this.seams[i] * 3
      const b = this.seams[i + 1] * 3
      for (let k = 0; k < 3; k++) normals[a + k] = normals[b + k] = (normals[a + k] + normals[b + k]) * 0.5
    }
    const skin = closedGrip()
    const count = skin.positions.length / 3
    const vertices = this.positions.length / 3 + 2 * count
    const indices = vertices < 65536 ? new Uint16Array(this.indices.length + 2 * skin.indices.length)
      : new Uint32Array(this.indices.length + 2 * skin.indices.length)
    const positions = new Float32Array(vertices * 3)
    const normalData = new Float32Array(vertices * 3)
    const colors = new Float32Array(vertices * 4)
    const partInfo = new Float32Array(vertices * 4)
    const uvs = new Float32Array(vertices * 2)
    positions.set(this.positions)
    normalData.set(normals)
    colors.set(this.colors)
    partInfo.set(this.partInfo)
    uvs.set(this.uvs)
    indices.set(this.indices)
    let at = this.indices.length
    for (const side of [-1, 1]) {
      const start = this.positions.length / 3 + (side === 1 ? count : 0)
      uvs.set(skin.uv, start * 2)
      for (let i = 0; i < count; i++) {
        const k = i * 3, j = (i + start) * 3, m = (i + start) * 4
        const finger = skin.traits[k + 1]
        // The pommel sits below the little finger, and the thumb just
        // touches the guard. Mirror the whole grasp, including the normals.
        positions[j] = -side * (skin.positions[k] + skin.pressure[k]) * .94
        positions[j+1] = skin.positions[k+1] + skin.pressure[k+1] - .058
        positions[j+2] = (skin.positions[k+2] + skin.pressure[k+2]) * .94
        normalData[j] = -side * skin.loadedNormals[k]
        normalData[j+1] = skin.loadedNormals[k+1] * .94
        normalData[j+2] = skin.loadedNormals[k+2]
        colors[m] = .30 + .058*finger
        colors[m+1] = .178 + .038*finger
        colors[m+2] = .126 + .029*finger
        colors[m+3] = finger
        partInfo[m] = FINISH_GLOVE
        partInfo[m+1] = side
        partInfo[m+2] = skin.traits[k]
      }
      for (let i = 0; i < skin.indices.length; i += 3) {
        indices[at++] = start + skin.indices[i]
        indices[at++] = start + skin.indices[i + (side === 1 ? 2 : 1)]
        indices[at++] = start + skin.indices[i + (side === 1 ? 1 : 2)]
      }
    }
    return { positions, indices, normals: normalData, colors, uvs, partInfo }
  }
}

let cachedDaggers: ReturnType<DaggersGeometry['buffers']> | undefined

function makeDaggersMesh(scene: Scene) {
  cachedDaggers ??= new DaggersGeometry().buffers()
  const { partInfo, ...attributes } = cachedDaggers
  const data = Object.assign(new VertexData(), attributes)
  const mesh = new Mesh('first person daggers', scene)
  data.applyToMesh(mesh)
  mesh.setVerticesData('partInfo', partInfo, false, 4)
  return mesh
}

export class ViewDaggers {
  private mesh: Mesh
  private material: ShaderMaterial
  private owned: Texture[] = []
  private matrixL = Matrix.Identity()
  private matrixR = Matrix.Identity()
  private gripL = new V()
  private gripR = new V()
  private slashTime = -10
  private slashSide: -1 | 1 = 1
  private resistance = 0

  constructor(
    scene: Scene,
    private readonly light: Lighting,
  ) {
    this.mesh = makeDaggersMesh(scene)
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.isPickable = false
    this.mesh.applyFog = false
    this.mesh.setEnabled(false)
    this.material = new ShaderMaterial(
      'daggers in hand',
      scene,
      { vertexSource, fragmentSource },
      {
        attributes: ['position', 'normal', 'color', 'uv', 'partInfo'],
        uniforms: [
          'projection',
          'view',
          'moon',
          'handSun',
          'beacons',
          'handColors',
          'poseL',
          'poseR',
          'gripL',
          'gripR',
          'claw',
          'slashGlow',
          'slashSide',
        ],
        samplers: ['hideTex', 'clothTex'],
      },
    )
    const texture = (name: string) => {
      const path = media('/art/' + name + '.webp')
      const found = scene.getTextureByName(path)
      if (found) return found
      const map = new Texture(path, scene)
      this.owned.push(map)
      return map
    }
    this.material.setTexture('hideTex', texture('leather'))
    this.material.setTexture('clothTex', texture('weave'))
    this.material.setVector3('moon', light.moon)
    this.material.backFaceCulling = false
    this.mesh.material = this.material
  }

  slash(time: number, side: -1 | 1 = 1, resistance = 0) {
    this.slashTime = time
    this.slashSide = side
    this.resistance = resistance
  }

  private handPose(
    side: -1 | 1,
    time: number,
    carry: typeof STILL_HANDS,
    lower: number,
    grip: V,
    matrix: Matrix,
    stroke: ReturnType<typeof bladeStroke>,
  ) {
    const { wind, arc, lift, brace, recoil } = stroke
    let sx = 0
    let sy = 0
    let sz = 0
    let sYaw = 0
    let sPitch = 0
    let sRoll = 0
    if (this.slashSide === side) {
      sx = side * (0.074 * wind - 0.4 * arc + 0.022 * recoil)
      sy = 0.069 * wind + 0.045 * lift - 0.08 * arc + 0.022 * recoil
      sz = -0.035 * wind + 0.14 * Math.sin(arc * Math.PI * 0.5) - 0.047 * recoil
      sYaw = side * (0.2 * wind - 0.72 * arc + 0.094 * recoil)
      sPitch = -0.134 * wind + 0.34 * arc - 0.13 * recoil
      sRoll = -side * (0.19 * wind - 0.56 * arc + 0.087 * recoil)
    } else {
      sx = side * 0.045 * brace
      sy = -0.055 * brace
      sz = -0.05 * brace
      sPitch = -0.14 * brace
    }

    const { moving, stride, lateral, depth } = carry
    const bobX = Math.sin(stride - 0.53) * 0.013 * moving + 0.026 * lateral
    const bobY = (0.011 * side * Math.sin(stride) + 0.006 * Math.cos(2 * stride - 1.06)) * moving
    const breathe = Math.cos(time * 2.8 + (side === 1 ? 0 : 1.1)) * 0.004

    grip.set(
      side * 0.34 + bobX + .014 + sx - side * 0.12 * lower,
      -0.245 + .016 * side + bobY + breathe + sy - 0.96 * lower,
      0.70 - .051 * side + sz + 0.015 * moving * side * Math.cos(stride) + 0.025 * depth,
    )
    Quaternion.RotationYawPitchRoll(
      -side * 0.34 + sYaw,
      0.56 - side * .081 + sPitch - 0.25 * lower,
      -side * 0.2 + sRoll - side * 0.18 * lower,
    ).toRotationMatrix(matrix)
  }

  render(actor: Actor, time: number, mix: number, carry = STILL_HANDS) {
    const visible = mix > 0 && actor.hp > 0
    this.mesh.setEnabled(visible)
    if (!visible) return
    this.material.setArray4('beacons', this.light.handLamps)
    this.material.setArray3('handColors', this.light.handColors)
    this.material.setFloat('handSun', this.light.handSun)

    const lower = (1 - clamp(mix, 0, 1)) ** 2
    const stroke = bladeStroke(time - this.slashTime, this.resistance)
    this.handPose(-1, time, carry, lower, this.gripL, this.matrixL, stroke)
    this.handPose(1, time, carry, lower, this.gripR, this.matrixR, stroke)
    this.material.setMatrix('poseL', this.matrixL)
    this.material.setMatrix('poseR', this.matrixR)
    this.material.setVector3('gripL', this.gripL)
    this.material.setVector3('gripR', this.gripR)
    this.material.setFloat('claw', Number(actor.claw))
    this.material.setFloat('slashGlow', stroke.glow)
    this.material.setFloat('slashSide', this.slashSide)
  }

  dispose() {
    this.mesh.setEnabled(false)
    this.mesh.dispose()
    this.material.dispose()
    for (const map of this.owned) map.dispose()
  }
}
