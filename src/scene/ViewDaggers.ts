import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Matrix, Quaternion, Vector3 as V, Vector4 } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { STILL_HANDS } from './Footwork'
import { clamp } from '../core/math'
import type { Actor, GameEvent } from '../core/types'
import { media } from '../media'
import { type Lighting, weaponLight } from './Lighting'
import { closedGrip } from './ViewBow'
import { HandInertia, linenFold, sleeveShader } from './ViewHands'
import { bladeStroke } from './BladeStroke'
import { cutTime } from '../core/slashTiming'
import metalwork from './meshes/dagger.bin?url&inline'

// Shares ViewBow's depth slice and lighting. Guard and pommel use the
// same draw as the articulated hands and blades.
const vertexSource = `
precision highp float;
attribute vec3 position, normal;
attribute vec4 color, partInfo;
attribute vec2 uv;
uniform mat4 projection, poseL, poseR, armL, armR;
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
    mat4 arm = isRight > .5 ? armR : armL;
    float side = partInfo.y;
    float t = clamp((w - .001) / .999, 0., 1.);
    // Sleeve starts inside the actual rear cuff, not at the blade axis.
    vec3 cuffWorld = (arm * vec4(side * .07948, -.14435, -.15675, 1.)).xyz;
    vec3 cuffDir = normalize(mat3(arm) * vec3(side * .028, -.085, -.125));
    vec3 shoulder = vec3(side * .46, -.55, .165);
    vec3 ctrl = cuffWorld + cuffDir * .195;
    vec3 center = mix(mix(cuffWorld, ctrl, t), mix(ctrl, shoulder, t), t);
    vec3 axis = normalize(mix(ctrl - cuffWorld, shoulder - ctrl, t));
    // Parallel-transport the cuff frame down the curved arm. A fixed
    // world up vector would snap the seam during an overhead recovery.
    vec3 x = normalize(cross(arm[1].xyz, cuffDir));
    vec3 k = cross(cuffDir, axis);
    vec3 right = x + cross(k,x) + cross(k,cross(k,x)) / max(.001,1.+dot(cuffDir,axis));
    mat3 sleeve = mat3(right, cross(axis,right), axis);
    point = center + sleeve * vec3(position.xy, 0.);
    surface = sleeve * normal;
  } else if(w < 0. && w >= -1.) {
    mat4 arm = isRight > .5 ? armR : armL;
    point = mix(grip + mat3(pose) * position, (arm * vec4(position, 1.)).xyz, -w);
    surface = mix(mat3(pose) * normal, mat3(arm) * normal, -w);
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
uniform sampler2D hideTex, clothTex, chasedTex;
uniform float claw, slashGlow, slashSide;
uniform float squeezeL, squeezeR;
uniform vec4 bladeWear;
${weaponLight}
${sleeveShader}
void main(){
  vec3 v = normalize(-point);
  vec3 n = normalize(surface);
  if(dot(v, n) < 0.) n = -n;
  float finish = detail.x;
  float ao = detail.y;
  float hide = texture2D(hideTex, grain * vec2(1., .82)).g;
  float scuff = texture2D(hideTex, grain * vec2(2., 1.6) + vec2(.19, .37)).r;
  vec3 base = dye.rgb;
  float metal = 0., rough = .55;
  float height = .7 * hide + .3 * scuff;
  if(finish < .5) {
    vec2 linen=sleeveFinish(grain,detail.z);
    base *= vec3(.81,.8,.72)*linen.x;
    height=linen.y;
    rough=.86;
  } else if(finish < 1.5) {
    float crease=0.;
    if(finish>1.1 && finish<1.35){
      // Rest-space grain hides the seams between fingertip UV charts.
      vec3 w=abs(normalize(cross(dFdx(hidePoint),dFdy(hidePoint))));
      w*=w;
      vec3 leather=texture2D(hideTex,hidePoint.yz).rgb*w.x
        +texture2D(hideTex,hidePoint.xz).rgb*w.y+texture2D(hideTex,hidePoint.xy).rgb*w.z;
      float load = detail.z < 0. ? squeezeL : squeezeR;
      float grainSize = fwidth(grain.y);
      float patches = texture2D(hideTex,hidePoint.zy*.69 + vec2(.19*detail.z,.07)).r;
      hide=leather.g;
      scuff=leather.r;
      height=.8*hide+.2*scuff;
      float panel = smoothstep(.4,.95,dye.a) * smoothstep(.19,.32,grain.y);
      panel *= 1.-smoothstep(.045,.135,max(grainSize,fwidth(grain.x)));
      float along = grain.y + .018*sin(grain.x*32.) + .017*scuff;
      float joint = min(abs(along-.59-load*.006), abs(along-.95));
      float fold = panel * (1.-smoothstep(.004,.018+grainSize,abs(joint-.042)));
      fold += .61*panel*(1.-smoothstep(.002,.014+grainSize,abs(joint-.081)));
      float dome = panel * (1.-smoothstep(.018,.066,joint));
      float patina = smoothstep(.16,.48,patches + .16*scuff) * (.31+.69*dome);
      base *= vec3(.89,.96,1.02) * (1. + .22*dome - (.32+.07*load)*fold);
      base += vec3(.082,.046,.019)*patina;
      height += .19*dome - .28*fold;
      float hem=abs(abs(grain.x)-.044+.003*sin(17.*grain.y)+.003*(patches-.35));
      float pixel=clamp(fwidth(hem),.001,.05);
      float piping=1.-smoothstep(.003,.008+pixel,hem);
      float phase=grain.y*177.+46.*hem;
      float thread=(.5+.5*sin(phase)*(1.-smoothstep(.85,3.,fwidth(phase))))*piping*panel;
      base*=1.-.46*piping*panel;
      base=mix(base,vec3(.58,.427,.28),thread*.69);
      height+=.19*thread-.078*piping*panel;
      crease=.73*fold+.39*piping*panel-.48*patina;
    }else if(finish>=1.35){
      // A rolled edge with tiny needle holes. Follow the physical
      // cross-lacing and eyelets with a narrow contact shadow on the cuff.
      float axis=abs(fract(grain.x+.25-.172*detail.z)-.5);
      float seam=abs(axis-.091-.003*sin(grain.y*31.+detail.z));
      float pixel=clamp(fwidth(grain.x),.001,.07);
      float hem=1.-smoothstep(.003,.007+pixel,seam);
      float phase=grain.y*272.+seam*87.;
      float thread=.55+.45*sin(phase)*(1.-smoothstep(.82,2.93,fwidth(phase)));
      vec2 grainMap=texture2D(hideTex,grain*vec2(1.,.64)+vec2(.16,.37)).gr;
      float rubbing=smoothstep(.26,.57,grainMap.y);
      float channel=1.-smoothstep(.004,.013+pixel,abs(axis-.069));
      float score=1.-smoothstep(.001,.006+pixel,abs(axis-.113));
      float joint=1.-smoothstep(.007,.019+pixel,axis);
      float row=(grain.y-.124)/.0691;
      float tie=abs(axis-.038*abs(1.-2.*fract(row)));
      float shadow=1.-smoothstep(.002,.012+pixel,tie);
      float contact=1.-smoothstep(.011,.023+pixel,length(vec2(axis-.038,.08*abs(fract(row+.5)-.5))));
      ao*=1.-max(contact*.64,shadow*.42)*smoothstep(-.29,0.,min(row,4.-row));
      base*=vec3(.91,.96,.95)*mix(.82,1.05,smoothstep(.08,.09,axis))*(.72+.48*rubbing);
      base=mix(base,vec3(.55,.37,.205),.61*hem*thread);
      base=mix(base,vec3(.69,.46,.27),.44*score*(.43+.57*rubbing));
      base*=1.-.4*channel-.45*joint;
      height+=.23*hem*(.3+thread)+.13*score-.22*channel-.59*joint+.87*grainMap.x;
      crease=channel+joint;
    }
    float wear = smoothstep(.24, .55, scuff);
    base *= clamp(.23 + 2.91 * hide + .22 * wear,.5,1.4);
    rough = clamp(mix(.79, .39, wear) + .19*crease, .34, .92);
  } else if(finish < 2.1) {
    float polish = smoothstep(.15,.47,scuff+.17*hide);
    // Tarnish stays in the recessed bands. Bright, burnished ridges
    // carry narrow highlights as the quillons pass under a lantern.
    base *= mix(vec3(.55,.46,.4),vec3(.98,.96,1.),polish);
    height *= .28;
    metal = .94;
    rough = .43 - .21 * polish;
  } else if(finish < 2.5) {
    // Reconstruct the tangent frame locally. UV V runs up the packed
    // atlas while the source glTF charts run down, so invert bitangent.
    vec4 chased = texture2D(chasedTex,grain);
    vec3 a=dFdx(point),b=dFdy(point);
    vec2 u=dFdx(grain),v=dFdy(grain);
    vec3 along=a*v.y-b*u.y, across=b*u.x-a*v.x;
    vec2 tilt=(chased.rg*(255./127.)-128./127.)*.86;
    along*=inversesqrt(max(1.e-20,dot(along,along)));
    across*=inversesqrt(max(1.e-20,dot(across,across)));
    n=normalize(n*sqrt(max(.12,1.-dot(tilt,tilt)))+
        sign(u.x*v.y-u.y*v.x)*(tilt.x*along-tilt.y*across));
    // Worn bronze survives only on the projecting lip. The low points of
    // the casting collect oxide, especially around the old chased flowers.
    float worn=clamp(2.*chased.a-1.,0.,1.);
    float bright=smoothstep(.232,.548,chased.b);
    float edge=smoothstep(.18,.57,length(tilt))*bright*(1.-worn);
    float oxide=(1.-bright)*smoothstep(.33,.56,scuff)*(.22+.35*worn);
    base=mix(vec3(.31,.205,.165),vec3(.81,.609,.403),bright);
    base=mix(base,vec3(.16,.246,.23),oxide)+vec3(.21,.205,.14)*edge;
    ao*=.68+.32*bright;
    rough=clamp(.193+.51*worn+.114*(1.-bright)-.22*edge,.16,.74);
    metal=.95-.21*worn-.45*oxide;
    height=.21*chased.b;
  } else {
    // Align the cold-worked bands with the cutting lip and fuller. A fine
    // grind runs obliquely across the older, longitudinal polishing marks.
    float across = 1. - 2.*abs(fract(grain.x*2.)-.5);
    float sharp = 1.-smoothstep(.058,.116,across);
    float groove = exp2(-sq((across-.567)*7.5))*(1.-smoothstep(.52,.91,grain.y));
    float streak=texture2D(hideTex,vec2(grain.x*.73,grain.y*.112+.27*detail.z)).r;
    float slope = grain.y + .036 * detail.z * across;
    float grind = 248.*slope + 2.6*sin(33.*slope+detail.z);
    float line=(.5+.5*sin(grind))*(1.-smoothstep(.67,3.,fwidth(grind)));
    float scar = smoothstep(.32,.53,scuff) * line * smoothstep(.08,.44,across);
    float patina = (1.-sharp)*(1.-smoothstep(.015,.32,grain.y))*(.38+hide);
    // A maker's lozenge and two diminishing chevrons behind the grind.
    vec2 stamp = vec2(abs(fract(2.*grain.x)-.5), 7.4*(grain.y-.085));
    float cut=abs(stamp.x+.71*abs(stamp.y)-.179);
    cut=min(cut,abs(stamp.x+.54*abs(stamp.y-.23)-.224));
    float pixel=clamp(fwidth(cut),.003,.23);
    float etch=(1.-smoothstep(.016-.5*pixel,.016+.5*pixel,cut))*min(1.,.052/pixel);
    etch*=.63+.37*smoothstep(.27,.52,scuff);
    // A turned shaft leaves a short oblique score on the leading lip.
    // Preserve its dark channel and the raised sliver of displaced steel.
    vec2 wear = detail.z < 0. ? bladeWear.xy : bladeWear.zw;
    vec2 scarY = grain.y + vec2(.034,-.022) * across - wear;
    float mark = min(abs(scarY.x),abs(scarY.y));
    float width = clamp(fwidth(grain.y) + .026*fwidth(across),.001,.08);
    float edgeWear = (1.-smoothstep(.08,.49,across)) * min(1.,.009/width);
    float notch = (1.-smoothstep(.001,.004+width*.5,mark)) * edgeWear;
    float burr = (1.-smoothstep(.001,.003+width*.45,abs(mark-.005))) * edgeWear;
    height += .53*streak - .29*groove - .28*scar - .29*etch;
    height += .24*burr - .65*notch;
    base *= clamp(.46+.76*streak+.48*hide+.24*sharp-.19*groove-.19*scar,.48,1.23);
    base *= mix(vec3(1.),vec3(.85,.68,.49),patina);
    base *= 1.-.52*etch-.72*notch+.46*burr;
    metal = .94-.24*patina;
    rough = clamp(.17+.36*hide+.22*patina+.16*scar+.09*groove-.10*sharp+.21*etch+.27*notch-.08*burr,.14,.59);
  }
  vec3 a = dFdx(point), b = dFdy(point);
  vec3 c = cross(b, n), d = cross(n, a);
  float det = dot(a, c);
  float relief = finish < .5 ? .00105 : finish < 1.5 ? .00113 : .00025;
  vec3 slope = dFdx(height) * c + dFdy(height) * d;
  n = normalize(max(abs(det), .00000001) * n - sign(det) * slope * relief);
  float grazing = pow(1. - sat(dot(n, v)), 3.);
  base = pow(clamp(base, 0., 1.), vec3(2.2));
  vec3 lit = lightWeapon(v, n, base, rough, metal);
  if(finish > 2.5) {
    // Keep the sharpened lip on the leading facet, including the taper.
    float edge = .25-.5*abs(fract(grain.x*2.)-.5);
    float aa = clamp(.5*fwidth(grain.x), .002, .06);
    float lip = (1.-smoothstep(.013-aa,.013+aa,edge))*min(1.,.021/aa);
    float flare = slashGlow * step(0., detail.z * slashSide);
    vec3 colour = mix(vec3(.34,.70,1.), vec3(1.,.052,.009), claw);
    lit += colour * (lip * (.043 + .38*flare + .6*claw) + .014*flare);
    lit += vec3(.48,.052,.011) * (.025+.17*grazing+.24*exp(-edge*28.))*claw;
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
const FINISH_ENGRAVED = 2.25
const FINISH_STEEL = 3

// CC0 Ornate Medieval Dagger, Sofia Pahaoja / Poly Haven. The offline
// packer in scripts/qa/dagger.mjs fits just the two castings to our grip.
function unpackHardware() {
  const bytes = Uint8Array.from(atob(metalwork.slice(metalwork.indexOf(',') + 1)), c => c.charCodeAt(0))
  const [count, length] = new Uint16Array(bytes.buffer, 0, 2)
  const data = new Int16Array(bytes.buffer, 4, count * 8)
  const indices = new Uint16Array(bytes.buffer, 4 + count * 16, length)
  return { count, data, indices }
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
    // Double-edged blade. Each quadrant runs from a sharpened lip, across
    // a shallow fuller, to the central ridge. Keep normals split at each
    // change of grind, sharing the same UV position on the mating facets.
    const stations: [number, number, number, number][] = [
      [0.025, 0.025, 0.0082, 0.82],
      [0.07, 0.0285, 0.0085, 0.96],
      [0.145, 0.0275, 0.0078, 1.0],
      [0.225, 0.0235, 0.0066, 1.03],
      [0.295, 0.0175, 0.0052, 1.06],
      [0.355, 0.0095, 0.0033, 1.1],
      [0.402, 0.0008, 0.00028, 1.14],
    ]
    const grind = [
      // Across the face, fraction of steel thickness, colour, occlusion.
      [0, 0, 0xe0e6ea, 1],
      [.086, .114, 0xcad0d4, 1],
      [.406, .461, 0xb5c1cc, .97],
      [.493, .477, 0x989fa8, .86],
      [.644, .562, 0x9fabb3, .88],
      [.748, .741, 0xafbdc4, .98],
      [.938, .964, 0x9aa6ae, .94],
      [1, 1, 0xd4dbe2, 1],
    ]
    const across = 4 * 2 * (grind.length - 1)
    for (let r = 0; r < stations.length; r++) {
      const [y, width, thick, shade] = stations[r]
      const curve = 0.013 * Math.sin((y / 0.402) * Math.PI)
      const fluted = clamp((.365 - y) / .12, 0, 1)
      for (let j = 0; j < 4; j++) {
        const edge = (j === 0 || j === 3 ? width : -.78 * width) + curve
        for (let k = 0; k < grind.length - 1; k++) {
          const v = this.positions.length / 3
          for (const a of [k, k + 1]) {
            const [u, section, hex, ao] = grind[j % 2 ? grind.length - 1 - a : a]
            const x = (j < 2 ? thick : -thick) * (u + fluted * (section - u))
            this.positions.push(x, y, edge * (1 - u) + curve * .35 * u)
            this.uvs.push((j + (j % 2 ? 1 - u : u)) / 4, (y - .025) / .377)
            this.colors.push(...this.rgb(hex, shade), 1)
            this.partInfo.push(FINISH_STEEL, handSide, 1 + (ao - 1) * fluted, 0)
          }
          if (r) this.indices.push(v - across, v - across + 1, v, v - across + 1, v + 1, v)
        }
      }
    }
  }

  private daggerAndHand(side: -1 | 1) {
    // The same pressure-fitted leather winding remains under the glove.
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
    // Narrow ferrules clamp the leather and hide the joins to the two
    // castings. The dark inner lip is visible below the little finger.
    for (const y of [-.111, .002]) {
      const band = (delta: number, radius: number, color: number): Ring =>
        ({ p: new V(0, y + delta, 0), rx: radius, rz: radius * 1.05, color })
      this.loft([
        band(-.005, .017, 0x563e31), band(-.003, .019, 0xb9864d),
        band(0, .0185, 0x5e493c), band(.003, .019, 0xd0a164), band(.005, .016, 0x684c35),
      ], 20, 0x70513a, FINISH_BRASS, side)
    }
    this.blade(side)
    // The sculpted grip is appended from the same cached finger surface
    // after normal generation. The cuff overlaps the narrow wrist.
    const firstArm = this.partInfo.length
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
    // Five pairs of rolled eyelets on the visible seam. The lace follows
    // the tapered surface; alternating over/under runs clear one another
    // at the crossing instead of disappearing into a flat painted X.
    const axis = new V(side * .028, -.085, -.125).normalize()
    const across = V.Cross(axis, V.Up()).normalize()
    const facing = V.Cross(across, axis).normalize()
    const lace = (t: number, bank: number, lift: number, radius: number, ao = 1): Ring => {
      const angle = 2 * Math.PI * (.25 + side * .172 + .038 * bank)
      const r = .039 + .01 * (t - .21) / .62
      const p = arm(t, r).p
      facing.scaleAndAddToRef(Math.sin(angle) * (r + lift), p)
      across.scaleAndAddToRef(Math.cos(angle) * (1.06 * r + lift), p)
      return { p, rx: radius, rz: radius, ao }
    }
    for (let i = 0; i < 5; i++) {
      const t = .22 + .145 * i
      for (const bank of [-1, 1]) {
        this.loft([
          lace(t, bank, -.0009, .0036, .55), lace(t, bank, .001, .0033),
          lace(t, bank, .0015, .0021), lace(t, bank, .001, .0014, .6),
          lace(t, bank, -.0007, .0014, .26),
        ], 9, 0xc28c50, FINISH_BRASS, side, axis, false)
        if (i === 4) continue
        const over = ((i & 1) ? bank : -bank) === side
        const length: Ring[] = []
        for (const f of [0, .07, .27, .5, .73, .93, 1]) {
          const arch = Math.sin(Math.PI * f)
          const height = f === 0 || f === 1 ? -.001 : .00185 + (over ? .0028 : 0) * arch
          length.push(lace(t + .145 * f, bank * (1 - 2 * f), height, .00125, .66 + .32 * arch))
        }
        this.loft(length, 6, 0xbd8953, FINISH_LEATHER, side, across, false)
      }
    }
    // The soft inner lip stays on the glove, while the stiff outer guard
    // follows the elbow. The unused fourth component stores this blend.
    for (let k = firstArm + 3; k < this.partInfo.length; k += 4) {
      const z = this.positions[(k >> 2) * 3 + 2]
      const weight = clamp((-z - .025) / .071, 0, 1)
      this.partInfo[k] = -weight * weight * (3 - 2 * weight)
    }
    // Bake irregular folds into a straight tube before bending it in the
    // shader. Concentrate sections near the compression under the cuff.
    const sleeveRings: Ring[] = []
    for (let k = 0; k <= 26; k++) {
      const t = (k / 26) ** 1.5
      const r = .043 + .022 * (1 - Math.exp(-12 * t)) + .013 * t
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
    const cast = unpackHardware()
    const count = skin.positions.length / 3
    const vertices = this.positions.length / 3 + 2 * (count + cast.count)
    const length = this.indices.length + 2 * (skin.indices.length + cast.indices.length)
    const indices = vertices < 65536 ? new Uint16Array(length) : new Uint32Array(length)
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
      const start = this.positions.length / 3 + (side === 1 ? count + cast.count : 0)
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
      const origin = start + count
      for (let i = 0; i < cast.count; i++) {
        const j = i + origin, k = i * 8
        for (let axis = 0; axis < 3; axis++) {
          positions[3 * j + axis] = cast.data[k + axis] / 180000
          normalData[3 * j + axis] = cast.data[k + 3 + axis] / 32760
        }
        uvs[2 * j] = cast.data[k + 6] / 32760
        uvs[2 * j + 1] = cast.data[k + 7] / 32760
        partInfo[4 * j] = FINISH_ENGRAVED
        partInfo[4 * j + 1] = side
        partInfo[4 * j + 2] = 1
        colors[4 * j + 3] = 1
      }
      for (const index of cast.indices) indices[at++] = origin + index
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

/** In camera space the knife and its grip share one rigid transform. Find
 * the elbow from the shoulder and wrist instead of rotating the entire
 * forearm with the blade. A late cut brings the striking shoulder forward.
 * Reuse all scratch storage and keep the wrist pivot fixed throughout. */
class DaggerArm {
  readonly matrix = Matrix.Identity()
  private readonly correction = Matrix.Identity()
  private readonly joint = Quaternion.Identity()
  private readonly socket: V
  private readonly axis: V
  private readonly wrist = new V()
  private readonly direction = new V()
  private readonly shoulder = new V()
  private readonly elbow = new V()
  private readonly pivot = new V()

  constructor(private readonly side: -1 | 1) {
    this.socket = new V(side * .054, -.067, -.043)
    this.axis = new V(side * .028, -.085, -.125).normalize()
  }

  solve(hand: Matrix, grip: V, reach: number) {
    const { side, shoulder, wrist, elbow, direction } = this
    V.TransformNormalToRef(this.socket, hand, wrist)
    wrist.addInPlace(grip)
    shoulder.set(side * (.213 - .047 * reach), -.194, .102 + .151 * reach).subtractInPlace(wrist)
    const span = Math.max(.1, shoulder.length())
    shoulder.normalize()
    // Intersect the two bone spheres. Ease the straight-arm limit so
    // the elbow never flips through a singularity at full extension.
    const upper = .377, fore = .337
    const distance = (span * span + fore * fore - upper * upper) / (2 * span)
    const extension = Math.max(0, distance - .287)
    const along = distance - extension + .042 * (1 - Math.exp(-extension / .042))
    const radius = Math.sqrt(Math.max(0, fore * fore - along * along))
    elbow.set(side * .63, -.93, -.16)
    shoulder.scaleAndAddToRef(-V.Dot(shoulder, elbow), elbow)
    elbow.normalize().scaleInPlace(radius)
    shoulder.scaleAndAddToRef(along, elbow)
    elbow.normalize()
    V.TransformNormalToRef(this.axis, hand, direction)
    // The inner leather accommodates a limited amount of wrist flex.
    const blend = clamp(.5 + .46 * V.Dot(direction, elbow), .39, .92)
    V.LerpToRef(direction, elbow, blend, elbow)
    Quaternion.FromUnitVectorsToRef(direction, elbow.normalize(), this.joint)
    this.joint.toRotationMatrix(this.correction)
    hand.multiplyToRef(this.correction, this.matrix)
    V.TransformNormalToRef(this.socket, this.matrix, this.pivot)
    this.matrix.setTranslation(wrist.subtractInPlace(this.pivot))
    return this.matrix
  }
}

const cleanEdges = new Vector4(-1, -1, -1, -1)
type Parry = { at: number; side: -1 | 1; force: number; marks: Vector4 }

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
  private readonly armL = new DaggerArm(-1)
  private readonly armR = new DaggerArm(1)
  private gripL = new V()
  private gripR = new V()
  private slashTime = -10
  private slashSide: -1 | 1 = 1
  private resistance = 0
  private contact?: number
  private parried?: Parry
  private inertia = new HandInertia()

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
          'armL',
          'armR',
          'gripL',
          'gripR',
          'claw',
          'slashGlow',
          'slashSide',
          'squeezeL',
          'squeezeR',
          'bladeWear',
        ],
        samplers: ['hideTex', 'clothTex', 'chasedTex'],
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
    this.material.setTexture('chasedTex', light.daggerTexture?.() ?? texture('dagger'))
    this.material.setVector4('bladeWear', cleanEdges)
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

  parry(at: number, hit: GameEvent, player: Actor) {
    if (at === this.parried?.at || !hit.incoming || hit.y === undefined) return
    const { x, y, z } = hit.incoming
    const force = clamp(Math.hypot(x, y, z) / 29, .3, 1)
    const height = clamp((hit.y - player.y) / player.height, 0, 1)
    const side = this.slashSide
    // Keep the first two distinct scars on each blade. A frame in the
    // film may still refer to the old marks, so never modify it in place.
    const marks = (this.parried?.marks ?? cleanEdges).clone()
    const first = side < 0 ? 'x' : 'z', next = side < 0 ? 'y' : 'w'
    const seat = .27 + .57 * height
    if (marks[first] < 0) marks[first] = seat
    else if (marks[next] < 0 && Math.abs(marks[first] - seat) > .035) marks[next] = seat
    this.parried = { at, side, force, marks }
    this.material.setVector4('bladeWear', marks)
  }

  capture() {
    return { at: this.slashTime, side: this.slashSide, resistance: this.resistance, contact: this.contact, parry: this.parried }
  }

  resetFilm(frame?: ReturnType<ViewDaggers['capture']>) {
    this.slash(frame?.at ?? -10, frame?.side, frame?.resistance, frame?.contact)
    this.parried = frame?.parry
    this.material.setVector4('bladeWear', this.parried?.marks ?? cleanEdges)
    this.inertia = new HandInertia()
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
      // The other shoulder gives way first. The free elbow trails by
      // 18 ms, rolling its edge outward before the cutting blade arrives.
      const follow = bladeStroke(time - this.slashTime - .018, this.resistance, this.contact)
      const reach = side < 0 ? 1 : .67
      sx = side * (.038 * brace + .021 * follow.arc)
      sy = -.035 * brace + .016 * follow.wind - .024 * follow.arc + .016 * follow.recover
      sz = -.052 * brace - .04 * follow.arc + .017 * follow.recover - .012 * follow.recoil
      sYaw = side * (.055 * follow.arc - .042 * follow.wind)
      sPitch = -.102 * brace + .08 * follow.arc - .041 * follow.recoil + .051 * follow.recover
      sRoll = -side * reach * (.19 * follow.arc + .056 * follow.lift + .036 * follow.recoil - .034 * follow.recover)
    }
    if (this.parried?.side === side) {
      const age = time - this.parried.at
      if (age > 0 && age < .125) {
        const shock = this.parried.force * Math.sin(16 * Math.PI * age) * Math.exp(-26 * age)
        sx += side * .008 * shock
        sy -= .005 * shock
        sz -= .019 * shock
        sPitch -= .068 * shock
        sRoll += side * .052 * shock
      }
    }

    const { moving, stride, lateral, depth } = carry
    const bobX = Math.sin(stride - 0.53) * 0.013 * moving + 0.026 * lateral
    const bobY = (0.011 * side * Math.sin(stride) + 0.006 * Math.cos(2 * stride - 1.06)) * moving
    const breathe = Math.cos(time * 2.8 + (side === 1 ? 0 : 1.1)) * 0.004

    // Lead with the left parrying hand. The right stays high and
    // chambered. Release the offset before the fast part of either cut.
    const parry = side === -1 ? 1 - brace : 0
    const gait = moving * Math.cos(stride - 0.25)
    // Tuck the elbows under acceleration. Release the wrist as a blade
    // comes across so the guard and the cutting edge still meet in time.
    const tuck = (carry.evade ?? 0) * (1 - brace)
    const sway = (1 - .75 * brace) * (1 - lower)
    const { x, y, z } = this.inertia
    grip.set(
      side * (.34 + .034 * tuck) + bobX + .014 + .033 * parry + sx - side * .12 * lower + sway * x,
      -.245 + .022 * side - .026 * parry + bobY + breathe + sy - .96 * lower + sway * y - .046 * tuck,
      .70 - .051 * side + .05 * parry + sz + .026 * side * gait + .025 * depth + sway * z - .045 * tuck,
    )
    Matrix.RotationYawPitchRollToRef(
      -side * .34 + sYaw + .16 * parry + .016 * gait + .86 * sway * x,
      .56 - side * .081 + .12 * parry + .034 * side * gait + sPitch - .25 * lower - sway * y,
      -side * .2 - .16 * parry + sRoll - side * (.18 * lower + .13 * tuck) - 1.3 * x * sway,
      matrix,
    )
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
    this.inertia.sample(actor, time)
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
    this.material.setMatrix('armL', this.armL.solve(this.matrixL, this.gripL, this.slashSide < 0 ? stroke.arc : 0))
    this.material.setMatrix('armR', this.armR.solve(this.matrixR, this.gripR, this.slashSide > 0 ? stroke.arc : 0))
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
