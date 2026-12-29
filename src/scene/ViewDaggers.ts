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
import { type Lighting, weaponLight } from './Lighting'
import { closedGrip } from './ViewBow'
import { linenFold } from './ViewHands'
import { bladeStroke } from './BladeStroke'
import { cutTime } from '../core/slashTiming'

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
uniform float squeezeL, squeezeR;
varying vec3 point, surface;
varying vec4 dye;
varying vec2 grain;
varying vec3 detail, hidePoint;
void main(){
  float isRight = step(0., partInfo.y);
  mat4 pose = isRight > .5 ? poseR : poseL;
  vec3 grip = isRight > .5 ? gripR : gripL;
  dye = color;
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
    // Parallel-transport the cuff frame down the curved arm. A fixed
    // world up vector would snap the seam during an overhead recovery.
    vec3 x = normalize(cross(pose[1].xyz, cuffDir));
    vec3 k = cross(cuffDir, axis);
    vec3 right = x + cross(k,x) + cross(k,cross(k,x)) / max(.001,1.+dot(cuffDir,axis));
    mat3 sleeve = mat3(right, cross(axis,right), axis);
    point = center + sleeve * vec3(position.xy, 0.);
    surface = sleeve * normal;
  } else {
    vec3 local = position;
    vec3 n = normal;
    if (partInfo.x > 1.1 && partInfo.x < 1.35) {
      float pressure = mix(squeezeL, squeezeR, isRight);
      local += (pressure - 1.) * color.rgb;
      vec3 delta = mod(floor(-w / vec3(65536.,256.,1.)),256.) - 128.;
      n += delta * ((1. - pressure) / 192.);
      dye.rgb = vec3(.30,.178,.126) + color.a * vec3(.058,.038,.029);
    }
    point = grip + mat3(pose) * local;
    surface = mat3(pose) * n;
  }
  hidePoint = position * 8.3;
  grain = uv;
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
      float panel = smoothstep(.4,.95,dye.a) * smoothstep(.19,.32,grain.y);
      float along = grain.y + .018*sin(grain.x*32.) + .017*scuff;
      float joint = min(abs(along-.59), abs(along-.95));
      float fold = panel * (1.-smoothstep(.004,.018+fwidth(along),abs(joint-.042)));
      float dome = panel * (1.-smoothstep(.018,.066,joint));
      base *= 1. + .26*dome - .32*fold;
      height += .19*dome - .28*fold;
      float hem=abs(abs(grain.x)-.044+.004*sin(17.*grain.y));
      float piping=1.-smoothstep(.003,.009+fwidth(hem),hem);
      float thread=.46+.46*sin(grain.y*149.+41.*hem);
      base=mix(base,vec3(.53,.392,.216),thread*piping*panel);
      height+=.097*piping*(1.+thread)*panel;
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
    // Tarnish stays in the recessed bands. Bright, burnished ridges
    // carry narrow highlights as the quillons pass under a lantern.
    base *= mix(vec3(.55,.46,.4),vec3(.98,.96,1.),polish);
    height *= .28;
    metal = .94;
    rough = .43 - .21 * polish;
  } else {
    // Forged satin steel with subtle lengthwise polish streaks.
    float streak = texture2D(hideTex, vec2(grain.x * 1.4, grain.y * .18)).g;
    float bevel=abs(fract(grain.x*2.)-.5);
    float polished=smoothstep(.29,.42,bevel);
    float score=abs(bevel-.172-.007*sin(27.*grain.y));
    float fuller=(1.-smoothstep(.018,.048+fwidth(score),score))*smoothstep(.02,.16,grain.y)
      *(1.-smoothstep(.54,.81,grain.y));
    float sheen = .64 + .37*streak + .22*polished + .12*smoothstep(.2,.85,grain.y) - .35*fuller;
    // Uneven grind and oblique scuffs catch light on opposite facets.
    // Filter scratches narrower than a pixel as the tip turns away.
    float run = grain.y + .17 * detail.z * bevel;
    float grind = run * 39. + .8 * sin(17. * run + detail.z);
    float aa = clamp(fwidth(grind), .02, .9);
    float mark = (1. - smoothstep(.018,.045+aa,abs(fract(grind)-.5))) * .08 / (.08+aa);
    mark *= smoothstep(.14,.48,scuff) * smoothstep(.13,.36,bevel);
    float patina = (1.-polished) * (1.-smoothstep(.02,.29,grain.y)) * (.35 + hide);
    height += .18*streak - .39*fuller - .39*mark;
    base *= (sheen - .22*mark) * mix(vec3(1.),vec3(.8,.65,.48),patina);
    metal = .92;
    rough = clamp(.18 + .22 * scuff + .21*patina + .32*mark - .06 * smoothstep(.5, 1., grain.y), .14, .46);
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
  if(finish > 2.5) {
    // Keep the sharpened lip on the leading facet, including the taper.
    float edge = min(grain.x, 1. - grain.x);
    float aa = clamp(.5*fwidth(grain.x), .002, .06);
    float lip = 1. - smoothstep(.028-aa, .028+aa, edge);
    float flare = slashGlow * step(0., detail.z * slashSide);
    vec3 colour = mix(vec3(.34,.70,1.), vec3(1.,.052,.009), claw);
    lit += colour * (lip * (.17 + .5*flare + .62*claw) + .04*flare);
    lit += vec3(.52, .07, .02) * (.22 + .55 * grazing) * claw;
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
// Non-sleeve vertices have a free fourth lane. Three signed bytes fit
// exactly in a float mantissa. Keep the packed value negative to leave
// the positive range for the sleeve's path coordinate.
const normalByte = (delta: number) => clamp(Math.round(delta * 192) + 128, 0, 255)
const FINISH_BRACER = 1.42
const FINISH_BRASS = 2
const FINISH_STEEL = 3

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
      const armWeight = sleeveAnchor ? 0.001 + 0.999 * (p.z / path[path.length - 1].p.z) : 0
      for (let j = 0; j <= sides; j++) {
        const a = (Math.PI * 2 * j) / sides
        const fold = sleeveAnchor ? linenFold(a, length, handSide) : 0
        const u = Math.sin(a) * rx * (1 + fold)
        const v = Math.cos(a) * rz * (1 + fold)
        this.positions.push(p.x + u * x.x + v * z.x, p.y + u * x.y + v * z.y, p.z + u * x.z + v * z.z)
        this.uvs.push(j / sides, length * 3.1)
        this.colors.push(r, g, b, 1)
        const shade = sleeveAnchor ? clamp(.84 + 1.5 * fold - .23 * Math.exp(-length * 47), .48, 1) : ao
        this.partInfo.push(finish, handSide, shade, armWeight)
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
      [0.402, 0.0008, 0.00028, 1.14],
    ]
    const first = this.positions.length / 3
    for (let r = 0; r < stations.length; r++) {
      const [y, width, thick, shade] = stations[r]
      const curve = 0.013 * Math.sin((y / 0.402) * Math.PI)
      // Split the four facets along each ridge so their reflections
      // separate as the wrist turns. The final edge wraps to U=1, not 0.
      const cross = [
        [0, width + curve, 0xebf3fc, 1.0],
        [thick, curve * 0.35, 0x7e8a9c, 0.88],
        [0, -width * 0.78 + curve, 0xd8e5f4, 0.96],
        [-thick, curve * 0.35, 0x7e8a9c, 0.88],
      ]
      for (let j = 0; j < 4; j++) {
        for (let k = j; k <= j + 1; k++) {
          const [x, z, hex, ao] = cross[k % 4]
          this.positions.push(x, y, z)
          this.uvs.push(k / 4, (y - 0.025) / 0.377)
          this.colors.push(...this.rgb(hex, shade), 1)
          this.partInfo.push(FINISH_STEEL, handSide, ao, 0)
        }
        if (r) {
          const v = first + r * 8 + j * 2
          this.indices.push(v - 8, v - 7, v, v - 7, v + 1, v)
        }
      }
    }
  }

  private daggerAndHand(side: -1 | 1) {
    // Turned pommel with a dark waist and two narrow polished collars.
    const band = (y: number, r: number, color: number, ao = 1): Ring => ({
      p: new V(0, y, 0), rx: r, rz: r * 1.11, color, ao,
    })
    const gold = 0xffd17a, patina = 0x65402a, brass = 0xc58c49
    this.loft([
      band(-.156, .006, gold), band(-.152, .011, brass),
      band(-.141, .019, brass), band(-.139, .021, gold),
      band(-.136, .021, gold), band(-.134, .019, patina, .64),
      band(-.131, .019, patina, .64), band(-.13, .021, gold),
      band(-.128, .021, gold), band(-.121, .016, brass),
      band(-.118, .016, patina), band(-.117, .019, gold),
      band(-.113, .019, brass), band(-.111, .017, patina),
    ], 14, brass, FINISH_BRASS, side)
    // 2. Leather-wrapped grip core + spiral leather cord
    this.loft(
      [
        { p: new V(0, -0.114, 0), rx: 0.016, rz: 0.018, ao: 0.78 },
        { p: new V(0, -0.056, 0), rx: 0.017, rz: 0.019, ao: 0.88 },
        { p: new V(0, 0.004, 0), rx: 0.016, rz: 0.018, ao: 0.82 },
      ],
      10,
      0x3a2018,
      FINISH_LEATHER,
      side,
    )
    const wrap: Ring[] = []
    for (let i = 0; i <= 54; i++) {
      const t = i / 54
      const theta = t * Math.PI * 10 * side
      wrap.push({
        p: new V(Math.sin(theta) * 0.0155, -0.11 + t * 0.11, Math.cos(theta) * 0.019),
        rx: 0.003,
        rz: 0.003,
        ao: 0.96,
      })
    }
    this.loft(wrap, 5, 0x6b3b27, FINISH_LEATHER, side, V.Up(), false)
    // The blade seats in a stepped ferrule. A separate swept tine on
    // either side leaves the centre collar visible between the wings.
    this.loft([
      band(-.002, .018, patina), band(0, .021, gold),
      band(.003, .021, brass), band(.005, .018, patina),
      band(.008, .019, patina), band(.011, .023, gold),
      band(.02, .023, brass), band(.022, .021, patina, .7),
      band(.024, .023, gold), band(.027, .023, brass), band(.031, .018, patina),
    ], 16, brass, FINISH_BRASS, side)
    for (const end of [-1, 1]) {
      const tine = (z: number, y: number, r: number, color: number): Ring => ({
        p: new V(0, y, end * z), rx: r, rz: r * .84, color,
      })
      this.loft([
        tine(.015, .015, .012, patina), tine(.026, .015, .012, brass),
        tine(.034, .016, .011, gold), tine(.036, .017, .009, patina),
        tine(.05, .023, .007, brass), tine(.053, .025, .009, gold),
        tine(.056, .028, .008, brass), tine(.064, .039, .002, gold),
      ], 8, brass, FINISH_BRASS, side, V.Up())
    }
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
    // Bake irregular folds into a straight tube before bending it in the
    // shader. Concentrate sections near the compression under the cuff.
    const sleeveRings: Ring[] = []
    for (let k = 0; k <= 26; k++) {
      const t = (k / 26) ** 1.5
      const r = .048 + .022 * (1 - Math.exp(-12 * t)) + .016 * t
      sleeveRings.push({ p: new V(0, 0, t * .41), rx: r, rz: .97 * r })
    }
    this.loft(sleeveRings, 26, 0x2b3952, FINISH_CLOTH, side, V.Right(), false, true)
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
        // A blade has no arrow shelf. Curl the exposed pads farther
        // around the winding and draw the thumb down across the index.
        const x = skin.positions[k] + skin.pressure[k]
        const y = skin.positions[k+1] + skin.pressure[k+1]
        const z = skin.positions[k+2] + skin.pressure[k+2]
        const tip = clamp((x - .002) / .017, 0, 1) * clamp((.026 - z) / .041, 0, 1)
        const thumb = clamp((y - .027) / .012, 0, 1)
        const middle = Math.exp(-(((y - .005) / .014) ** 2))
        const curl = tip * (.65 + .105 * middle - .26 * clamp(Math.abs(y) / .036, 0, 1) - .56 * thumb)
        const c = Math.cos(curl), s = Math.sin(curl)
        const nx = skin.loadedNormals[k], nz = skin.loadedNormals[k+2]
        positions[j] = -side * (c*x + s*z) * .94
        // Pads spread on the winding. Use each finger's own transverse
        // UV chart, fading the expansion before the web of the hand.
        const pad = clamp(skin.uv[2*i], -.08, .08) * (.012 + .003 * middle) * finger * tip
        const fan = clamp((.012 - y) / .046, 0, 1)
        // Compress the empty space between the curled digits more than
        // the pads themselves. A smooth monotone warp keeps the glove
        // continuous across the webs. The guard hand sits a little looser.
        const gather = clamp((x + .011) / .04, 0, 1) * (side === 1 ? 1 : .87)
        let slope = 0
        const crease = (center: number, depth: number) => {
          const t = clamp(.5 + (y - center) / .007, 0, 1)
          slope += depth * 6 * t * (1 - t) / .007
          return depth * t * t * (3 - 2 * t)
        }
        const squeeze = .0056 - crease(-.023, .0028) - crease(-.003, .0036) - crease(.019, .0018)
        // Transform the normal by the inverse local compression.
        const normalY = .94 / (1 - gather * slope)
        positions[j+1] = y - .058 + (.0036 * fan - .003 * thumb) * tip + pad + gather * squeeze
        positions[j+2] = (c*z - s*x) * .94
        normalData[j] = -side * (c*nx + s*nz)
        normalData[j+1] = skin.loadedNormals[k+1] * normalY
        normalData[j+2] = c*nz - s*nx
        // The glove dye is derived from finger coverage in the shader.
        // Reuse RGB for the shared bow skin's pressure delta, mirrored
        // into the curled grip frame. No extra buffer or vertex uploads.
        colors[m] = -side * (c*skin.pressure[k] + s*skin.pressure[k+2]) * .94
        colors[m+1] = skin.pressure[k+1]
        colors[m+2] = (c*skin.pressure[k+2] - s*skin.pressure[k]) * .94
        colors[m+3] = finger
        partInfo[m] = FINISH_GLOVE
        partInfo[m+1] = side
        partInfo[m+2] = skin.traits[k]
        const dx = skin.normals[k] - nx
        const dz = skin.normals[k+2] - nz
        const rx = normalByte(-side * (c*dx + s*dz))
        const ry = normalByte(normalY * (skin.normals[k+1] - skin.loadedNormals[k+1]))
        const rz = normalByte(c*dz - s*dx)
        partInfo[m+3] = -(rx * 65536 + ry * 256 + rz)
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
  private traceGrip = new V()
  private tracePose = Matrix.Identity()
  private traceCarry = STILL_HANDS
  private traceLower = 0
  private matrixL = Matrix.Identity()
  private matrixR = Matrix.Identity()
  private gripL = new V()
  private gripR = new V()
  private slashTime = -10
  private slashSide: -1 | 1 = 1
  private resistance = 0
  private contact?: number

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
          'squeezeL',
          'squeezeR',
        ],
        samplers: ['hideTex', 'clothTex'],
      },
    )
    light.bindWeaponSky?.(this.material)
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

  slash(time: number, side: -1 | 1 = 1, resistance = 0, contact?: number) {
    this.slashTime = time
    this.slashSide = side
    this.resistance = resistance
    this.contact = contact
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
    const { wind, arc, lift, brace, recover, recoil } = stroke
    let sx = 0
    let sy = 0
    let sz = 0
    let sYaw = 0
    let sPitch = 0
    let sRoll = 0
    if (this.slashSide === side) {
      sx = side * (0.074 * wind - 0.4 * arc + 0.022 * recoil)
      sy = 0.069 * wind + 0.045 * lift - 0.08 * arc + 0.022 * recoil - 0.036 * recover
      sz = -0.035 * wind + 0.14 * Math.sin(arc * Math.PI * 0.5) - 0.047 * recoil - 0.029 * recover
      sYaw = side * (0.2 * wind - 0.72 * arc + 0.094 * recoil - 0.115 * recover)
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

    // Lead with the left parrying hand. The right stays high and
    // chambered. Release the offset before the fast part of either cut.
    const parry = side === -1 ? 1 - brace : 0
    const gait = moving * Math.cos(stride - 0.25)
    grip.set(
      side * 0.34 + bobX + .014 + .033 * parry + sx - side * 0.12 * lower,
      -0.245 + .022 * side - .026 * parry + bobY + breathe + sy - 0.96 * lower,
      0.70 - .051 * side + .05 * parry + sz + 0.026 * side * gait + 0.025 * depth,
    )
    Quaternion.RotationYawPitchRoll(
      -side * 0.34 + sYaw + .16 * parry + .016 * gait,
      0.56 - side * .081 + .12 * parry + .034 * side * gait + sPitch - 0.25 * lower,
      -side * 0.2 - .16 * parry + sRoll - side * 0.18 * lower,
    ).toRotationMatrix(matrix)
  }

  // Reconstruct the blade at the same instants as the sweep. Reuse
  // the real pose curve, including the armour check and moving wrist.
  traceTip(progress: number, tip: V, base: V) {
    const age = cutTime(progress)
    this.handPose(this.slashSide, this.slashTime + age, this.traceCarry, this.traceLower,
      this.traceGrip, this.tracePose, bladeStroke(age, this.resistance, this.contact))
    const m = this.tracePose.m
    const at = (out: V, length: number) => out.set(m[4] * length, m[5] * length, m[6] * length).addInPlace(this.traceGrip)
    at(tip, .402)
    at(base, .264)
  }

  render(actor: Actor, time: number, mix: number, carry = STILL_HANDS) {
    const visible = mix > 0 && actor.hp > 0
    this.mesh.setEnabled(visible)
    if (!visible) return
    this.material.setArray4('beacons', this.light.handLamps)
    this.material.setArray3('handColors', this.light.handColors)
    this.material.setFloat('handSun', this.light.handSun)

    const lower = (1 - clamp(mix, 0, 1)) ** 2
    this.traceCarry = carry
    this.traceLower = lower
    const stroke = bladeStroke(time - this.slashTime, this.resistance, this.contact)
    this.handPose(-1, time, carry, lower, this.gripL, this.matrixL, stroke)
    this.handPose(1, time, carry, lower, this.gripR, this.matrixR, stroke)
    this.material.setMatrix('poseL', this.matrixL)
    this.material.setMatrix('poseR', this.matrixR)
    this.material.setVector3('gripL', this.gripL)
    this.material.setVector3('gripR', this.gripR)
    this.material.setFloat('claw', Number(actor.claw))
    // The off hand braces lightly. Only the cutting hand checks hard on
    // contact, releasing the grip as the blade comes back under guard.
    const strike = Math.min(1, .12 + .41 * stroke.wind + .5 * stroke.brace +
      .2 * stroke.lift + .32 * stroke.recoil)
    const guard = .12 + .19 * stroke.brace
    this.material.setFloat('squeezeL', this.slashSide < 0 ? strike : guard)
    this.material.setFloat('squeezeR', this.slashSide > 0 ? strike : guard)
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
