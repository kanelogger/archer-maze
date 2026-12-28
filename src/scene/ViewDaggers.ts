import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Matrix, Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { SPEEDS } from '../config/balance'
import { clamp, distanceSq } from '../core/math'
import type { Actor } from '../core/types'
import { media } from '../media'
import type { Lighting } from './Lighting'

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
varying vec3 detail;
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
varying vec3 detail;
uniform mat4 view;
uniform vec3 moon;
uniform vec4 beacons[3];
uniform sampler2D hideTex, clothTex;
uniform float claw, slashGlow;
float sat(float v) { return clamp(v, 0., 1.); }
float sq(float v) { return v * v; }
vec3 response(vec3 L, vec3 V, vec3 N, vec3 base, float rough, float metal) {
  float nl = sat(dot(N, L)), nv = max(.05, dot(N, V));
  vec3 H = normalize(L + V);
  float nh = sat(dot(N, H)), a2 = sq(sq(rough));
  float D = a2 / (3.14159 * sq(nh * nh * (a2 - 1.) + 1.));
  float k = sq(rough + 1.) * .125;
  float masking = .25 / (mix(nl, 1., k) * mix(nv, 1., k));
  vec3 f0 = mix(vec3(.045), base, metal);
  vec3 fresnel = f0 + (1. - f0) * pow(1. - sat(dot(V, H)), 5.);
  float spec = D * masking;
  return nl * ((1. - metal) * (1. - fresnel) * base / 3.14159 + (spec / (1. + .25 * spec)) * fresnel);
}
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
    float wear = smoothstep(.24, .55, scuff);
    base *= .48 + 1.68 * hide + .16 * wear;
    rough = clamp(mix(.74, .44, wear), .36, .92);
  } else if(finish < 2.5) {
    base *= .68 + 1.15 * hide;
    metal = .84;
    rough = .24 + .28 * scuff;
  } else if(finish < 3.5) {
    // Forged satin steel with subtle lengthwise polish streaks.
    float streak = texture2D(hideTex, vec2(grain.x * 1.4, grain.y * .18)).g;
    float sheen = .82 + .42 * streak + .12 * smoothstep(.2, .85, grain.y);
    base *= sheen;
    metal = .92;
    rough = clamp(.18 + .22 * scuff - .06 * smoothstep(.5, 1., grain.y), .14, .46);
  } else {
    // Tempered edge accent that ignites crimson under Sharp Claw.
    vec3 edgeCol = mix(vec3(.56, .88, 1.), vec3(1., .19, .08), claw);
    float grazing = pow(1. - sat(dot(n, v)), 2.5);
    float intensity = mix(.55 + .35 * slashGlow, 1.05 + .45 * slashGlow, claw);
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
  mat3 cameraBasis = mat3(view);
  vec3 light = cameraBasis * moon;
  float grazing = pow(1. - sat(dot(n, v)), 3.);
  base = pow(clamp(base, 0., 1.), vec3(2.2));
  float up = .5 + .5 * dot(n, cameraBasis[1]);
  vec3 sky = mix(vec3(.135, .164, .224), vec3(.365, .57, .92), up);
  vec3 lit = base * (.8 * sky + mix(vec3(.18, .12, .08), vec3(.36, .43, .55), up));
  lit += vec3(1.55, 2.01, 2.73) * response(light, v, n, base, rough, metal);
  vec3 bounce = cameraBasis * normalize(vec3(-.3, .72, -.53));
  lit += .55 * vec3(.69, .85, 1.) * response(bounce, v, n, base, rough, metal);
  lit += sky * (.18 * grazing + .26 * metal * base + .018) * sq(1. - rough);
  if(finish > 2.5 && finish < 3.5 && claw > .5) {
    lit += vec3(.52, .07, .02) * (.22 + .55 * grazing);
  }
  for(int i = 0; i < 3; ++i){
    if(beacons[i].w <= 0.) continue;
    vec3 offset = (view * vec4(beacons[i].xyz, 1.)).xyz - point;
    float d2 = max(.001, dot(offset, offset));
    float falloff = sq(sat(1. - d2 / 21.16)) / (.76 + d2);
    vec3 source = beacons[i].w * falloff * vec3(10., 3.32, .66);
    lit += source * (response(offset * inversesqrt(d2), v, n, base, rough, metal) + .019 * base);
  }
  lit *= 1.24 * ao;
  lit = pow(clamp((lit * (2.51 * lit + .03)) / (lit * (2.43 * lit + .59) + .14), 0., 1.), vec3(.454545));
  gl_FragColor = vec4(lit, 1.);
}
`

const FINISH_CLOTH = 0
const FINISH_LEATHER = 1
const FINISH_BRASS = 2
const FINISH_STEEL = 3
const FINISH_EDGE = 4

const ease = (x: number) => {
  const v = clamp(x, 0, 1)
  return v * v * (3 - 2 * v)
}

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
    // 5. Gloved palm & four curled fingers wrapping the hilt
    const palmX = side * 0.024
    this.loft(
      [
        { p: new V(palmX * 1.15, -0.095, -0.018), rx: 0.024, rz: 0.034, ao: 0.72 },
        { p: new V(palmX, -0.055, -0.012), rx: 0.029, rz: 0.041, ao: 0.92 },
        { p: new V(palmX * 0.9, -0.018, -0.004), rx: 0.026, rz: 0.038, ao: 0.95 },
      ],
      10,
      0x4f2d21,
      FINISH_LEATHER,
      side,
    )
    for (let f = 0; f < 4; f++) {
      const y = -0.012 - f * 0.021
      const r = 0.0098 - (f === 3 ? 0.0014 : 0)
      this.loft(
        [
          { p: new V(side * 0.032, y, 0.01), rx: r, rz: r * 1.1, ao: 0.95 },
          { p: new V(side * 0.018, y, 0.026), rx: r * 1.05, rz: r * 1.1, ao: 1.0 },
          { p: new V(-side * 0.008, y - 0.001, 0.025), rx: r, rz: r * 1.05, ao: 0.96 },
          { p: new V(-side * 0.021, y - 0.002, 0.008), rx: r * 0.88, rz: r, ao: 0.82 },
        ],
        7,
        f % 2 ? 0x5c3626 : 0x4b2b20,
        FINISH_LEATHER,
        side,
        V.Up(),
      )
    }
    // Thumb bracing upward against the guard
    this.loft(
      [
        { p: new V(side * 0.028, -0.048, -0.024), rx: 0.012, rz: 0.013, ao: 0.86 },
        { p: new V(side * 0.018, -0.018, -0.027), rx: 0.011, rz: 0.012, ao: 0.96 },
        { p: new V(side * 0.006, 0.006, -0.021), rx: 0.009, rz: 0.01, ao: 1.0 },
      ],
      7,
      0x583324,
      FINISH_LEATHER,
      side,
      V.Right(),
    )
    // 6. Leather vambrace cuff + brass trim band + linen forearm sleeve
    this.loft(
      [
        { p: new V(side * 0.028, -0.072, -0.022), rx: 0.031, rz: 0.034, ao: 0.74 },
        { p: new V(side * 0.048, -0.104, -0.078), rx: 0.038, rz: 0.041, ao: 0.9 },
        { p: new V(side * 0.082, -0.152, -0.168), rx: 0.049, rz: 0.052, ao: 0.98 },
      ],
      12,
      0x43271e,
      FINISH_LEATHER,
      side,
      V.Up(),
    )
    this.loft(
      [
        { p: new V(side * 0.036, -0.084, -0.042), rx: 0.036, rz: 0.039, ao: 1.0 },
        { p: new V(side * 0.041, -0.092, -0.056), rx: 0.037, rz: 0.04, ao: 1.0 },
      ],
      12,
      0xdca14c,
      FINISH_BRASS,
      side,
      V.Up(),
    )
    const sleeveRings: Ring[] = []
    const sleeveSteps = 12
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
    this.loft(sleeveRings, 16, 0x263149, FINISH_CLOTH, side, V.Up(), false, true)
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
    return {
      positions: new Float32Array(this.positions),
      indices: new Uint16Array(this.indices),
      normals: new Float32Array(normals),
      colors: new Float32Array(this.colors),
      uvs: new Float32Array(this.uvs),
      partInfo: new Float32Array(this.partInfo),
    }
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

const SLASH_DURATION = 0.26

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
  private readonly beacons = new Array<number>(12).fill(0)
  private readonly nearest = new Array<number>(3)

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
          'beacons',
          'poseL',
          'poseR',
          'gripL',
          'gripR',
          'claw',
          'slashGlow',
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

  slash(time: number, side: -1 | 1 = 1) {
    this.slashTime = time
    this.slashSide = side
  }

  private illuminate(actor: Actor, time: number) {
    const ranks = this.nearest
    const data = this.beacons
    ranks.fill(36)
    data.fill(0)
    for (const lamp of this.light.lamps) {
      const d = distanceSq(actor, lamp)
      if (d >= ranks[2]) continue
      let i = 2
      while (i > 0 && d < ranks[i - 1]) {
        ranks[i] = ranks[i - 1]
        data.copyWithin(i * 4, (i - 1) * 4, i * 4)
        i--
      }
      ranks[i] = d
      const k = 4 * i
      data[k] = lamp.x
      data[k + 1] = lamp.y
      data[k + 2] = lamp.z
      data[k + 3] =
        (1 - d / 196) * (1 + 0.045 * Math.sin(time * 11 + lamp.z) + 0.025 * Math.cos(time * 17 + lamp.x))
    }
    this.material.setArray4('beacons', data)
  }

  private handPose(side: -1 | 1, time: number, motion: number, lower: number, grip: V, matrix: Matrix) {
    const elapsed = time - this.slashTime
    const active = elapsed >= 0 && elapsed < SLASH_DURATION
    const u = active ? elapsed / SLASH_DURATION : 0
    const isSwinging = active && this.slashSide === side
    const isOff = active && this.slashSide !== side

    let sx = 0
    let sy = 0
    let sz = 0
    let sYaw = 0
    let sPitch = 0
    let sRoll = 0
    if (isSwinging) {
      // Quick outward-up windup, crisp diagonal snap across front, smooth return.
      const wind = u < 0.2 ? ease(u / 0.2) : 0
      const cut = u >= 0.16 && u < 0.56 ? ease((u - 0.16) / 0.34) : u >= 0.56 ? 1 : 0
      const back = u >= 0.52 ? ease((u - 0.52) / 0.48) : 0
      const arc = cut * (1 - back)
      sx = side * (0.09 * wind * (1 - cut) - 0.38 * arc)
      sy = 0.06 * wind * (1 - cut) + 0.04 * Math.sin(cut * Math.PI) * (1 - back) - 0.08 * arc
      sz = -0.04 * wind * (1 - cut) + 0.14 * Math.sin(arc * Math.PI * 0.5)
      sYaw = -side * (0.24 * wind * (1 - cut) + 0.72 * arc)
      sPitch = -0.16 * wind * (1 - cut) + 0.34 * arc
      sRoll = -side * (0.24 * wind * (1 - cut) - 0.56 * arc)
    } else if (isOff) {
      const brace = Math.sin(Math.PI * u)
      sx = side * 0.045 * brace
      sy = -0.055 * brace
      sz = -0.05 * brace
      sPitch = -0.14 * brace
    }

    const bobX = Math.sin(time * 9.5 + (side === 1 ? 0 : 0.6)) * 0.014 * motion
    const bobY = Math.sin(time * 19 + (side === 1 ? 0 : Math.PI)) * 0.011 * motion
    const breathe = Math.cos(time * 2.8 + (side === 1 ? 0 : 1.1)) * 0.004

    grip.set(
      side * 0.34 + bobX + sx - side * 0.12 * lower,
      -0.245 + bobY + breathe + sy - 0.96 * lower,
      0.72 + sz + 0.01 * motion * Math.cos(time * 9.5),
    )
    Quaternion.RotationYawPitchRoll(
      -side * 0.34 + sYaw,
      0.56 + sPitch - 0.25 * lower,
      -side * 0.2 + sRoll - side * 0.18 * lower,
    ).toRotationMatrix(matrix)
  }

  render(actor: Actor, time: number, mix: number) {
    const visible = mix > 0 && actor.hp > 0
    this.mesh.setEnabled(visible)
    if (!visible) return
    this.illuminate(actor, time)

    const motion = clamp(Math.hypot(actor.vx, actor.vz) / SPEEDS[0], 0, 2)
    const lower = (1 - clamp(mix, 0, 1)) ** 2
    const elapsed = time - this.slashTime
    const slashGlow = elapsed >= 0 && elapsed < SLASH_DURATION ? Math.sin((Math.PI * elapsed) / SLASH_DURATION) : 0

    this.handPose(-1, time, motion, lower, this.gripL, this.matrixL)
    this.handPose(1, time, motion, lower, this.gripR, this.matrixR)
    this.material.setMatrix('poseL', this.matrixL)
    this.material.setMatrix('poseR', this.matrixR)
    this.material.setVector3('gripL', this.gripL)
    this.material.setVector3('gripR', this.gripR)
    this.material.setFloat('claw', Number(actor.claw))
    this.material.setFloat('slashGlow', slashGlow)
  }

  dispose() {
    this.mesh.dispose()
    this.material.dispose()
    for (const map of this.owned) map.dispose()
  }
}
