import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Matrix, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { COOLDOWN, MAX_CHARGE } from '../config/balance'
import { clamp, rng } from '../core/math'
import type { Actor } from '../core/types'
import { type Lighting, weaponLight } from './Lighting'
import yewGrain from './glsl/yew.glsl?raw'
import { media } from '../media'
import { gloveInput, gloveSurface, type Glove } from './GloveSurface'
import { HandInertia, HandPattern, linenFold, sleeveShader, type HandPiece, type Section as Row } from './ViewHands'
import { STILL_HANDS } from './Footwork'

function ease(t: number) {
  const u = clamp(t, 0, 1)
  return u * u * (3 - 2 * u)
}

const nockZ = -0.234,
  drawZ = -0.437
const restX = 0.031,
  restY = 0.074

// A dedicated view model. Preserve its perspective and self-occlusion, but
// reserve a thin slice of depth just beyond the camera near plane for it.
const vertexSource = `
precision highp float;
attribute vec3 position, normal, drawnNormal;
attribute vec3 tailoring;
attribute vec4 color, flex;
attribute vec2 uv;
uniform mat4 projection, pose, wrist;
uniform vec3 grip;
uniform float pull, handPull, gripPressure, raised, recoil, uncurl, loaded;
varying vec3 point, surface;
varying vec4 dye;
varying vec2 grain;
varying float hand;
varying vec3 glove, hidePos, planeWeight;
void main(){
  float part = floor(flex.w * .1);
  float flexion = part > .5 ? handPull : pull;
  if(tailoring.y>.5) flexion=part < .5 ? gripPressure : clamp(flexion,0.,1.);
  vec3 p = position + flexion * flex.xyz;
  vec3 n = mix(normal, drawnNormal, flexion);
  // The string springs forward independently while the drawing hand
  // stays at the cheek. A fresh arrow comes up held between the fingers.
  if(part > .5 && loaded < 1.) {
    if(part > 1.5) p += tailoring.z * vec3(-.021, .002, .027) * (recoil * uncurl);
    p = (wrist * vec4(p,1.)).xyz;
    n = mat3(wrist) * n;
  }
  point = grip + mat3(pose) * p;
  surface = mat3(pose) * n;
  grain = uv;
  dye = vec4(color.rgb, flex.w - 10. * part);
  hand = step(1.5, part);
  glove = vec3(tailoring.xy, color.a);
  hidePos = position * 8.3;
  vec3 w = abs(normal);
  w *= w;
  planeWeight = w / max(.00001,w.x+w.y+w.z);
  float invAspect = projection[0].x / projection[1].y;
  vec2 xy = point.xy * vec2(invAspect,1.) * (1.34 + .09 * raised);
  gl_Position = vec4(xy, -.84 * point.z - .016, point.z);
  if(loaded < .001 && part > .5 && part < 1.5) gl_Position = vec4(2.,0.,0.,1.);
}
`

const fragmentSource = `
precision highp float;
varying vec3 point, surface;
varying vec4 dye;
varying vec2 grain;
varying float hand;
varying vec3 glove, hidePos, planeWeight;
uniform mat4 view;
uniform vec3 moon;
uniform sampler2D hideTex, clothTex;
uniform float claw, pull, loaded, energy;
uniform vec3 grip;
uniform mat4 pose;
${weaponLight}
${yewGrain}
${sleeveShader}
float stripeAt(float dist, float radius) {
  float pixel = max(.000001, .65 * fwidth(dist));
  return 1. - smoothstep(radius - pixel, radius + pixel, abs(dist));
}
vec3 hideSample(vec3 p) {
  return planeWeight.x*texture2D(hideTex,p.zy).rgb +
         planeWeight.y*texture2D(hideTex,p.xz).rgb +
         planeWeight.z*texture2D(hideTex,p.xy).rgb;
}
// Filter the ends of the stitches as they recede towards the bow hand.
float waxedThread(float along) {
  float dash = smoothstep(-.64,.35,cos(along*6.28318));
  return mix(dash,.56,smoothstep(.19,.52,fwidth(along)));
}
// Uneven pigmentation along the vane. Fade each octave independently as
// individual barbules fall below a pixel during a draw.
float barbs(float u) {
  vec2 f=fract((floor(u)+vec2(0.,1.))*.1031);
  f*=f+33.33;
  vec2 tone=fract(f*f*2.);
  float value=mix(tone.x,tone.y,smoothstep(.08,.9,fract(u)));
  return (value-.5)*(1.-smoothstep(.36,1.,fwidth(u)));
}
void main(){
  vec3 v = normalize(-point);
  vec3 n = normalize(surface);
  if(dot(v,n)<0.) n=-n;
  float detail = texture2D(hideTex,grain).g;
  float scuff = texture2D(hideTex,2.36*grain+vec2(.26,.14)).r;
  float cleft=0., tuck=0., ridge=0., stitches=0., compression=0.;
  float nap=0., patina=0., gusset=0., tab=0.;
  if(glove.y > .5) {
    // Rest-space triplanar grain continues across the finger webs. A finer
    // projection brings up pores in grazing light without a second texture.
    vec3 hide=hideSample(hidePos);
    detail=hide.g;
    scuff=hide.r;
    nap=hideSample(hidePos*3.73+vec3(.41,.83,.24)).g-.24;
    patina=hideSample(hidePos*.52+vec3(.71,.38,.92)).g-.24;
    float load=sat(pull);
    // The glove UVs measure offsets across a digit and length along the
    // flexed bone. Fade the pattern where those charts meet on the palm.
    float panel=smoothstep(.36,.94,glove.z)*smoothstep(.18,.29,grain.y);
    panel*=1.-smoothstep(.029,.088,max(fwidth(grain.x),.42*fwidth(grain.y)));
    float along=grain.y+.027*sin(grain.x*31.+.4)+.019*(scuff-.43);
    float joint=min(abs(along-mix(.59,.456,hand)),abs(along-mix(.95,.897,hand)));
    float fold=stripeAt(joint-.048,.009)+.57*stripeAt(joint-.082,.005);
    float edge=abs(grain.x)-.042+.0037*sin(21.*grain.y)+.005*nap;
    cleft=.64*panel*stripeAt(edge,.0076);
    stitches=.87*panel*stripeAt(edge,.0028)*waxedThread(grain.y*22.3+edge*21.);
    // Stretched leather over the knuckle, gathered ridges on either side.
    compression=panel*(.57+.43*load)*stripeAt(joint,.071);
    tuck=panel*fold*(.4+.42*load);
    ridge=panel*(.71*stripeAt(joint-.031,.011)+.54*stripeAt(joint-.068,.006)
        +.38*stripeAt(abs(edge)-.011,.004));
    // Piecework in millimetres on the relaxed glove follows the deformation
    // without jumping between the UV charts at the finger roots.
    vec3 p=hidePos*(1000./8.3)-hand*vec3(31.,74.,-234.);
    if(hand>.5){
      float back=smoothstep(34.,51.,p.x)*(1.-smoothstep(77.,88.,p.x));
      float web=smoothstep(-14.,7.,p.y)*back;
      float flap=p.z+59.-.021*sq(p.x-58.)-.074*p.y+nap*1.5;
      float channel=web*stripeAt(flap,1.23);
      float lip=web*stripeAt(flap+2.06,.58);
      gusset=web*smoothstep(-1.2,1.3,flap);
      cleft+=.77*channel;
      ridge+=.54*lip;
      float row=(p.x-.12*p.y+.065*p.z)/2.78;
      stitches+=.57*lip*stripeAt(flap+2.06,.35)*waxedThread(row);
      // The saddle stitch turns around the thumb. Its inner edge darkens
      // where the thumb pad presses into the side of the index finger.
      float thumb=p.z+13.+.48*(p.x-47.)+.015*sq(p.x-47.);
      float pad=smoothstep(40.,48.,p.x)*(1.-smoothstep(71.,83.,p.x))*smoothstep(-6.,9.,p.y);
      float binding=pad*stripeAt(thumb-.74,1.14);
      cleft+=.64*binding;
      tuck+=.44*pad*stripeAt(thumb+7.,4.6);
      stitches+=.61*binding*stripeAt(thumb-.72,.38)*waxedThread((p.x-.42*p.z)/3.48);
      // The serving bears against a dark, replaceable fingertip facing.
      float tip=grain.y+.15*grain.x+.015*nap;
      tab=panel*smoothstep(.605,.63,tip);
      cleft+=.54*panel*stripeAt(tip-.62,.015);
      stitches+=.68*panel*stripeAt(tip-.641,.0046)*waxedThread((p.y-.61*p.z)/3.7);
    }
    float pinch=along-mix(.59,.456,hand)-.078*grain.x-.006*load;
    float folds=stripeAt(pinch+.043,.009)+.51*stripeAt(pinch+.077,.006);
    tuck+=panel*folds*(.22+.25*load);
    ridge+=.42*panel*stripeAt(pinch+.025,.008);
    stitches=sat(stitches);
    cleft=sat(cleft);
    tuck=sat(tuck);
  } else if(dye.w>6.5 && dye.w<8.5) {
    nap=texture2D(hideTex,grain*vec2(3.,3.7)+vec2(.17,.63)).g-.24;
    patina=texture2D(hideTex,grain*vec2(1.,.49)+vec2(.38,.26)).g-.24;
    if(dye.w<7.5) {
      // The turned edge lies over the heel of the glove. A shallow groove
      // and opposing raised lips continue beneath the crossed lacing.
      float hem=grain.y-.069-.0049*sin(grain.x*12.566);
      cleft=stripeAt(hem,.0063);
      stitches=stripeAt(hem,.0019)*waxedThread(grain.x*33.);
      ridge=.56*stripeAt(abs(hem)-.009,.003);
      float seam=abs(grain.x-.33925)*6.28318;
      float bound=hand*smoothstep(.24,.287,grain.y)*(1.-smoothstep(.755,.81,grain.y));
      cleft+=bound*stripeAt(seam,.047);
      ridge+=bound*stripeAt(seam-.073,.028);
      compression=bound*stripeAt(seam,.364);
      float stud=(grain.y-.2924)/.0918;
      float eyelet=length(vec2(seam-.31,(fract(stud+.5)-.5)*.56));
      tuck=bound*stripeAt(eyelet,.083);
      // A rolled forearm guard protects the bow arm against string slap.
      // The two leather returns flatten underneath the retaining cuffs.
      float guard=(1.-hand)*smoothstep(.17,.24,grain.y)*(1.-smoothstep(.79,.84,grain.y));
      float angle=abs(fract(grain.x+.5)-.5)*6.28318;
      float guardEdge=angle-.723+.084*sin(grain.y*5.41)+.017*nap;
      gusset=guard*smoothstep(.0,.10,guardEdge);
      cleft+=.67*guard*stripeAt(guardEdge,.036);
      ridge+=.42*guard*stripeAt(guardEdge+.065,.026);
      float puncture=guard*stripeAt(guardEdge+.102,.032);
      tuck+=.46*puncture;
      stitches+=.9*puncture*waxedThread(grain.y*59.+.75*guardEdge);
    } else {
      cleft=.6*stripeAt(abs(abs(grain.y-.0578)-.0374)-.009,.0028);
    }
  }
  vec2 cloth=vec2(1.,0.);
  if(dye.w<.5)cloth=sleeveFinish(grain,2.*hand-1.);
  float height = dye.w < .5 ? cloth.y : .75*detail+.25*scuff;
  height += .76*nap + .21*ridge + .26*stitches - .36*cleft - .34*tuck;
  // Surface-gradient bump mapping on both sides of the leather and sleeve.
  vec3 a = dFdx(point), b = dFdy(point);
  vec3 c = cross(b,n), d = cross(n,a);
  float det = dot(a,c);
  float relief = dye.w < 1.5 || dye.w > 6.5 ? .00092 : .00019;
  relief += .00035 * glove.y;
  vec3 slope = dFdx(height) * c + dFdy(height) * d;
  n = normalize(max(abs(det),.00000001)*n - sign(det)*slope*relief);
  mat3 cameraBasis = mat3(view);
  vec3 light = cameraBasis * moon;
  float diffuse = max(dot(n,light),0.);
  float glint = max(0.,dot(normalize(light+v),n));
  float grazing = pow(1.-clamp(dot(n,v),0.,1.),3.);
  vec3 base = dye.rgb;
  float metal = 0., rough=.49, goldLine=0.;
  if(dye.w < .5) {
    base *= vec3(.81,.8,.72)*cloth.x;
    // Raised ribs at the pressure fold where the linen disappears into leather.
    base *= 1. - .23*stripeAt(grain.y-.122,.0045) - .14*stripeAt(grain.y-.143,.003);
    rough = .89;
  } else if(dye.w < 1.5 || (dye.w > 6.5 && dye.w < 8.5)) {
    float wear = smoothstep(.26,.52,scuff);
    base *= clamp(.30+2.74*detail+.2*wear,.47,1.42);
    base *= mix(vec3(1.),vec3(.86,1.,1.15),glove.y);
    // The four pads darken the winding before it emerges next to the
    // thumb and little finger. Keep this tied to the relaxed grip space.
    if(glove.y<.5 && dye.w<1.5){
      float wrap=1.-smoothstep(.207,.27,length(hidePos.xz));
      float gripShade=wrap*(1.-smoothstep(.29,.52,abs(hidePos.y)));
      base*=1.-gripShade*(.27+.11*sat(pull));
    }
    base *= clamp(.98+.82*patina+.59*nap+.084*ridge-.35*cleft-.228*tuck,.43,1.29);
    base*=mix(vec3(1.),vec3(.65,.74,.8),gusset);
    base*=mix(vec3(1.),vec3(.58,.66,.72),tab);
    base=mix(base,vec3(.484,.347,.219)*(.89+.28*wear),.81*stitches);
    // Polished pressure points and dry, open-grained areas have distinct
    // highlights. Leave the seam dull even in the nearest lantern pool.
    rough = clamp(mix(.744,.461,wear)-.093*compression+.14*cleft+.09*tuck-.54*nap,.36,.92);
    if(dye.w > 7.5) {
      // The gold welts are filtered in cuff space instead of tiny geometry.
      goldLine = stripeAt(abs(grain.y-.0578)-.0374,.0061);
    } else if(dye.w > 6.5 && hand < .5) {
      float angle = abs(fract(grain.x+.5)-.5)*6.28318;
      float axial = abs(grain.y/3.4-.147);
      float motif = (angle/.51 + axial/.068)*.028;
      goldLine = stripeAt(motif-.028,.00165)+stripeAt(motif-.015,.0007);
    }
  } else if(dye.w < 2.5 || dye.w > 8.5) {
    vec4 wood=varnishedYew(hideTex,grain);
    base*=wood.rgb*vec3(.87,1.,1.08);
    rough=wood.w;
    float lamination=abs(sin(grain.x*6.283185));
    // A pale sapwood strip is trapped between the darker outer veneers.
    float seam=stripeAt(lamination-.61,.055);
    base*=mix(vec3(1.),vec3(1.17,1.32,1.48),seam);
    if (dye.w > 8.5) {
      float axial=grain.y;
      float tapered=1.-smoothstep(.97,1.4,axial);
      float engraving=abs(lamination-.296*tapered);
      float turned=.075+.073*sin(12.*axial+18.*lamination);
      float cell=abs(fract(axial*3.1)-.5);
      float scroll=abs(lamination-.17-.38*cell-turned);
      float scored=stripeAt(engraving,.057)+.72*stripeAt(scroll,.07);
      base*=1.-.29*sat(scored)*tapered;
      goldLine=stripeAt(lamination-.82,.052)
        +tapered*(.72*stripeAt(engraving,.025)+.57*stripeAt(scroll,.024));
      base*=mix(vec3(.82,.70,.65),vec3(1.19,1.13,1.07),smoothstep(.36,.92,lamination));
      base *= 1.-.31*smoothstep(1.81,1.865,grain.y);
    }
  } else if(dye.w < 3.5) {
    goldLine = 1.;
  }
  goldLine=sat(goldLine);
  vec3 goldTint = dye.w > 6.5 ? vec3(.88,.59,.21) : dye.rgb;
  // Fine polish marks cross the turned cuffs. Recesses that see less
  // handling keep their darker oxide, especially near the inlaid wire.
  float polish = smoothstep(.16,.45,detail*.68+scuff*.32);
  vec3 patinated = mix(vec3(.54,.43,.38),vec3(1.,1.01,1.06),polish);
  base = mix(base,goldTint*patinated,goldLine);
  metal = (.71+.18*polish)*goldLine;
  rough = mix(rough,.45-.22*polish,goldLine);
  rough = min(.98,rough+.23*sat(length(fwidth(n))));
  base = pow(clamp(base,0.,1.),vec3(2.2));
  float up = .5 + .5*dot(n,cameraBasis[1]);
  vec3 lit=lightWeapon(v,n,base,rough,metal);
  // In close view the drawn arrow no longer exists in the world rig.
  // Reconstruct its emitting point from the same flex as the shaft.
  vec3 tip = grip + mat3(pose)*vec3(${restX},${restY},${nockZ + .899} + (${drawZ})*pull);
  vec3 offset = tip-point;
  float radius2 = max(.0001,dot(offset,offset));
  float spill = loaded*energy*energy*sq(sat(1.-radius2/.29))/(.052+radius2);
  vec3 crystalLight = mix(vec3(.025,.69,1.),vec3(1.,.14,.028),claw);
  lit += crystalLight*spill*.109*(response(offset*inversesqrt(radius2),v,n,base,rough,metal)+.025*base);
  if(dye.w < .5) lit += vec3(.11,.21,.32)*grazing*(.19+.58*up);
  // Hand contact and material occlusion are applied after lighting.
  lit *= 1.23*glove.x;
  lit *= (1.-.29*cleft-.16*tuck+.18*stitches)*(1.-.17*compression*(1.-glove.y));
  lit = pow(clamp((lit*(2.51*lit+.03))/(lit*(2.43*lit+.59)+.14),0.,1.),vec3(.454545));
  if(dye.w > 3.5 && dye.w < 4.5) {
    // Dark serving at the nock takes the load. Filter the spiral of the
    // exposed linen at the narrow end, where it approaches a single pixel.
    float fibre = 18.84956*grain.x + 326.*grain.y;
    float twist = sin(fibre)*(1.-smoothstep(.85,2.6,fwidth(fibre)));
    float offset = abs(hidePos.y - .6142);
    float serving = 1.-smoothstep(.69,.72,offset);
    float bind = stripeAt(abs(offset-.63)-.024,.009);
    vec3 thread = mix(dye.rgb,lit,.67)*(.67+.31*diffuse*handSun+.18*twist);
    lit = mix(thread,thread*vec3(.51,.37,.33),serving);
    lit = mix(lit,vec3(.67,.49,.27),bind*.7);
  }
  if(dye.w > 4.5 && dye.w < 5.5) {
    vec3 crystal = mix(vec3(.22,.87,1.), vec3(1.,.17,.055), claw);
    lit = crystal*(.62+.17*energy+.19*diffuse) + vec3(.39)*pow(glint,5.) + .16*grazing;
  }
  if(dye.w > 5.5 && dye.w < 6.5) {
    // The sweep is already in the mesh. Let the fine fibres fan slightly
    // away from the quill and keep one soft, mottled mark near the binding.
    float v=grain.y;
    float root=grain.x+v*v*(.011*grain.x-.006)+.002*(detail-.2);
    float streak=.31*barbs(root*126.)+.22*barbs(root*263.+7.);
    float stain=root+.031*barbs(root*37.)+.018*(detail-.2);
    float marking=1.-smoothstep(.035,.108,abs(stain-.23));
    vec3 vane=mix(lit,dye.rgb,.39);
    vane*=mix(vec3(1.),vec3(.60,.55,.50),marking*(.84-.29*v));
    float band=1.-smoothstep(.011,.036,abs(stain-.37));
    vane*=mix(vec3(1.),vec3(.39,.34,.38),band*(.93-.44*v));
    float fade=.53+.47*smoothstep(.0,.21,v);
    float sheen=.11*grazing+.16*abs(dot(n,light));
    lit=vane*fade*(.68+sheen+streak+.155*v);
  }
  gl_FragColor = vec4(lit,1.);
}
`

const fabric = 0,
  hide = 1,
  yew = 2,
  brass = 3,
  thread = 4,
  crystal = 5,
  feather = 6,
  vambrace = 7,
  cuff = 8,
  inlaidYew = 9
const leather = 0x633827,
  darker = 0x3c201a,
  gold = 0xe9ad50,
  copper = 0xb57534
const still = V.Zero()
const row = (p: V, width: number, depth = width, motion = still): Row => ({ p, width, depth, motion })

function makeHand(draw: boolean) {
  const origin = draw ? new V(restX, restY, nockZ) : still
  return { origin, pattern: new HandPattern(draw, origin, draw ? new V(0, 0, drawZ) : still) }
}

// Both weapon rigs use a closed grip. Keep its immutable CPU surface
// separate from the WebGL resources owned by a single match.
let gripSkin: Glove | undefined
export function closedGrip() {
  if (!gripSkin) {
    const { pattern, origin } = makeHand(false)
    gripSkin = prepared.get(false) ?? gloveSurface(gloveInput(pattern, origin))
  }
  return gripSkin
}

// While the menu is visible, move iso-surface extraction off the UI thread.
// A very early start can use either hand already delivered. No match waits
// on a worker, and a blocked Worker URL still gives identical geometry.
const prepared = new Map<boolean, Glove>()
let finishPrime: ((completed: boolean) => void) | undefined
let cachedBow: ReturnType<BowGeometry['buffers']> | undefined

export function primeGloves(): Promise<boolean> {
  if (cachedBow || finishPrime || typeof Worker === 'undefined') return Promise.resolve(false)
  return new Promise((resolve) => {
    let worker: Worker
    try {
      worker = new Worker(new URL('./GloveWorker.ts', import.meta.url), { type: 'module' })
    } catch {
      resolve(false)
      return
    }
    const finish = (completed: boolean) => {
      if (finishPrime !== finish) return
      finishPrime = undefined
      worker.terminate()
      resolve(completed)
    }
    finishPrime = finish
    worker.onerror = (event) => {
      event.preventDefault()
      finish(false)
    }
    worker.onmessageerror = () => finish(false)
    worker.onmessage = ({ data }: MessageEvent<{ draw: boolean; skin: Glove }>) => {
      if (finishPrime !== finish) return
      prepared.set(data.draw, data.skin)
      if (prepared.size === 2) finish(true)
    }
    try {
      for (const draw of [false, true]) {
        const { pattern, origin } = makeHand(draw)
        worker.postMessage(gloveInput(pattern, origin))
      }
    } catch {
      finish(false)
    }
  })
}

if (import.meta.hot) import.meta.hot.dispose(() => finishPrime?.(false))

// All parts share one immutable vertex stream. Each section records its
// relaxed and fully drawn pose, including the nock, fingers and both strings.
class BowGeometry {
  private gloves: {
    skin: Glove
    origin: V
    draw: boolean
    shade: ReturnType<HandPattern['contactShade']>
  }[] = []
  private points: number[] = []
  private indices: number[] = []
  private flex: number[] = []
  private colors: number[] = []
  private tailoring: number[] = []
  private uv: number[] = []
  private seams: number[] = []

  private tube(
    path: Row[],
    color: number,
    finish: number,
    sides = 12,
    hint = V.Right(),
    pattern?: HandPattern,
    piece?: HandPiece,
  ) {
    let x = hint,
      length = 0
    const first = this.points.length / 3
    for (let i = 0; i < path.length; i++) {
      const { p, width, depth, motion } = path[i]
      if (i) length += V.Distance(p, path[i - 1].p)
      const direction = path[Math.min(path.length - 1, i + 1)].p
        .subtract(path[Math.max(0, i - 1)].p)
        .normalize()
      if (Math.abs(V.Dot(x, direction)) > 0.995) x = Math.abs(direction.y) < 0.8 ? V.Up() : V.Forward()
      const z = V.Cross(direction, x).normalize()
      x = V.Cross(z, direction).normalize()
      const start = this.points.length / 3
      this.seams.push(start, start + sides)
      for (let j = 0; j <= sides; j++) {
        const angle = (Math.PI * 2 * j) / sides
        const sleeve = piece?.profile === 'linen'
        const buckle = sleeve ? linenFold(angle, length, pattern?.draw ? 1 : -1) : 0
        const sin = Math.sin(angle),
          cos = Math.cos(angle)
        const u = sin * width * (1 + buckle)
        const v = cos * depth * (1 + buckle)
        const px = p.x + u * x.x + v * z.x,
          py = p.y + u * x.y + v * z.y,
          pz = p.z + u * x.z + v * z.z
        this.points.push(px, py, pz)
        this.flex.push(motion.x, motion.y, motion.z, finish)
        this.uv.push(j / sides, length * 3.4)
        let ambient = 1
        if (sleeve) {
          ambient = clamp(0.89 + 1.85 * buckle - 0.26 * Math.exp(-(((length - 0.034) / 0.013) ** 2)), 0.42, 1)
        } else if (piece?.profile === 'arm') {
          const distance = Math.min(Math.abs(length - 0.055), Math.abs(length - 0.247))
          ambient = 0.6 + 0.4 * clamp((distance - 0.017) / 0.012, 0, 1)
        }
        this.tailoring.push(ambient, 0, 0)
        const gain = clamp(1 + 1.35 * buckle, 0.7, 1.056) / 255
        this.colors.push((color >> 16) * gain, ((color >> 8) & 255) * gain, (color & 255) * gain, 1)
        if (i && j) {
          const n = start + j
          this.indices.push(n - sides - 2, n - sides - 1, n - 1, n - sides - 1, n, n - 1)
        }
      }
    }
    // Close the exposed ends of the bracer, bindings and rivets.
    if (!piece || piece.profile === 'linen') return
    for (const end of [0, path.length - 1]) {
      const ring = first + end * (sides + 1)
      const index = this.points.length / 3
      const { p, motion } = path[end]
      this.points.push(p.x, p.y, p.z)
      this.flex.push(motion.x, motion.y, motion.z, finish)
      this.uv.push(0.5, this.uv[ring * 2 + 1])
      this.colors.push((color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255, 1)
      this.tailoring.push(0.72, this.tailoring[ring * 3 + 1], this.tailoring[ring * 3 + 2])
      for (let j = 0; j < sides; j++) {
        const edge = ring + j
        if (end) this.indices.push(index, edge, edge + 1)
        else this.indices.push(index, edge + 1, edge)
      }
    }
  }

  private bow() {
    // Leather wrapping spirals up the handle. Reinforced bronze nocks
    // follow the recurved limbs when the string bends them towards the eye.
    this.tube([row(new V(0, -0.107, 0), 0.017), row(new V(0, 0.107, 0), 0.017)], darker, hide)
    const wrapping: Row[] = []
    for (let i = 0; i <= 176; i++) {
      const theta = (i * Math.PI) / 8
      wrapping.push(row(new V(0.021 * Math.sin(theta), -0.108 + i * 0.0011, 0.021 * Math.cos(theta)), 0.004))
    }
    this.tube(wrapping, leather, hide, 6, V.Up())
    for (const side of [-1, 1]) {
      const rim = (t: number, width: number) => row(new V(0, side * t, 0), width)
      this.tube([rim(0.083, 0.023), rim(0.086, 0.026), rim(0.11, 0.026), rim(0.115, 0.018)], darker, hide, 20)
      this.tube(
        [rim(0.087, 0.026), rim(0.089, 0.027), rim(0.094, 0.027), rim(0.096, 0.026)],
        copper,
        brass,
        20,
      )
      const rail = (u: number, scale = 1, x = 0, z = 0) => {
        const y = 0.102 + 0.541 * u
        const bend = 0.3 * u * u - 0.237 * u ** 8 - 0.046 * Math.sin(u * Math.PI)
        const taper = 1 - 0.86 * clamp((u - 0.963) / 0.037, 0, 1)
        const width = (0.023 - 0.013 * u + 0.003 * u ** 10) * scale * taper
        const motion = new V(0, -side * 0.062 * u, -0.136 * u * u)
        return row(new V(x, side * y, z - bend), width * 0.78, width, motion)
      }
      const limb: Row[] = []
      for (let i = 0; i <= 60; i++) {
        limb.push(rail(i / 60))
      }
      this.tube(limb, 0x995626, inlaidYew, 24)
      // Same lozenge, chased pin and narrow horn bindings as the world bow.
      const fillet = (u: number, side: number, r: number, lift = 0) => {
        const ring = rail(u)
        const p = ring.p.add(new V(ring.width * side, 0, -ring.depth * Math.sqrt(1 - side * side) - lift))
        return row(p, r, r, ring.motion)
      }
      for (const edge of [-1, 1]) {
        const line: Row[] = []
        for (let j = 0; j <= 12; j++)
          line.push(fillet(0.086 + (0.147 * j) / 12, edge * 0.81 * (1 - Math.abs(j - 6) / 6), 0.0016))
        this.tube(line, gold, brass, 8)
      }
      this.tube(
        [fillet(0.155, 0, 0.006), fillet(0.155, 0, 0.006, 0.003), fillet(0.155, 0, 0.002, 0.006)],
        gold,
        brass,
        12,
      )
      for (const [a, b] of [
        [0.025, 0.062],
        [0.078, 0.101],
        [0.755, 0.79],
        [0.901, 0.919],
        [0.953, 0.989],
      ]) {
        const collar: Row[] = []
        for (let j = 0; j <= 6; j++)
          collar.push(rail(a + ((b - a) * j) / 6, j === 0 || j === 6 ? 0.98 : 1.23))
        this.tube(collar, a > 0.9 ? copper : gold, brass, 20)
      }
      const end = rail(0.934)
      this.tube(
        [
          row(end.p, 0.00121, 0.00121, end.motion),
          row(new V(restX, restY, nockZ), 0.00121, 0.00121, new V(0, 0, drawZ)),
        ],
        0xd8cbad,
        thread,
        6,
      )
    }
  }

  private arrow() {
    const shaft = (z: number, r: number, w = r, x = 0, y = 0) =>
      row(new V(restX + x, restY + y, nockZ + z), r, w, new V(0, 0, drawZ))
    this.tube([shaft(0, 0.0051), shaft(0.897, 0.0051)], 0xbb8143, 10 + yew)
    for (const offset of [0.024, 0.032, 0.18, 0.188, 0.824, 0.832]) {
      this.tube(
        [shaft(offset, 0.0053), shaft(offset + 0.002, 0.006), shaft(offset + 0.005, 0.0053)],
        darker,
        10 + hide,
      )
    }
    this.tube(
      [shaft(0.852, 0.008), shaft(0.865, 0.012), shaft(0.88, 0.012), shaft(0.89, 0.008)],
      gold,
      10 + brass,
    )
    this.tube([shaft(0.874, 0.011), shaft(0.89, 0.018, 0.029), shaft(0.954, 0.0001)], white, 10 + crystal, 4)
    for (const j of [-1, 1]) {
      this.tube(
        [
          shaft(0.865, 0.003, 0.003, 0, j * 0.036),
          shaft(0.89, 0.004, 0.004, 0, j * 0.027),
          shaft(0.95, 0.002),
        ],
        0xbde7ed,
        10 + brass,
        6,
      )
    }
    for (let vane = 0; vane < 3; vane++) this.flight(vane)
  }

  private flight(vane: number) {
    // Each flight has a fixed, distinct cut. The quill stays buried in the
    // shaft while the filaments bow back towards the nock and curl outwards.
    const sample = rng(0xb4771 + vane)
    const rows = [0, 0.36, 0.72, 0.91, 1]
    const count = 68
    let previous: number[] = []
    const tint = vane === 0 ? [0.87, 0.78, 0.65] : [0.83, 0.804, 0.752]
    for (let i = 0; i <= count; i++) {
      const u = i === 0 || i === count ? i / count : (i + 0.44 * (sample() - 0.5)) / count
      const height = 0.00036 + 0.0146 * Math.sin(Math.PI * u) ** 0.57 * (1.38 - 0.82 * u)
      const lean = 0.019 * (1 - Math.exp(-5 * u)) * (1 - u ** 3)
      const curl = 0.13 + 0.035 * Math.cos(13 * u + vane)
      const fray = (sample() - 0.53) * 0.075
      const value = 0.941 + sample() * 0.088
      const split = i > 2 && i < count - 2 && sample() < 0.185
      const root = split ? 0.36 + sample() * 0.53 : 1
      const gap = 0.00023 + sample() * 0.00094
      const tip = (v: number, side: number) => {
        const free = v > root ? (v - root) / (1 - root) : 0
        const angle = (vane * 2 * Math.PI) / 3 + 0.12 + 0.19 * u + v * v * curl + side * free * 0.017
        const reach = v * (1 + v * v * fray - free * (side < 0 ? 0.071 : 0.022))
        const r = 0.00456 + height * reach
        const z = 0.04 + 0.136 * u - lean * reach * (0.86 + 0.14 * reach) + side * gap * free * 0.55
        const index = this.points.length / 3
        this.points.push(restX + r * Math.sin(angle), restY + r * Math.cos(angle), nockZ + z)
        this.uv.push(u, v)
        this.flex.push(0, 0, drawZ, 10 + feather)
        this.tailoring.push(1, 0, 0)
        this.colors.push(tint[0] * value, tint[1] * value, tint[2] * value, 1)
        return index
      }
      // The two banks of an opening share vertices below the split. Thin
      // slits follow the barbs without removing a wedge of the whole vane.
      const bank = rows.map((v) => tip(v, -1))
      if (i) {
        for (let j = 1; j < rows.length; j++) {
          this.indices.push(previous[j - 1], bank[j - 1], bank[j], previous[j - 1], bank[j], previous[j])
        }
      }
      previous = rows.map((v, j) => (v > root ? tip(v, 1) : bank[j]))
    }
  }

  private hand(draw: boolean) {
    const { origin, pattern } = makeHand(draw)
    const finishes = { fabric, hide, brass, vambrace, cuff }
    const skin = draw ? prepared.get(draw) ?? gloveSurface(gloveInput(pattern, origin)) : closedGrip()
    this.gloves.push({ skin, origin, draw, shade: pattern.contactShade() })
    for (const piece of pattern.pieces) {
      if (piece.profile === 'finger' || piece.profile === 'palm') continue
      this.tube(
        piece.rings,
        piece.tint,
        finishes[piece.finish] + (draw ? 20 : 0),
        piece.sides,
        piece.hint,
        pattern,
        piece,
      )
    }
  }

  buffers() {
    this.bow()
    this.arrow()
    this.hand(false)
    this.hand(true)
    const normals = (points: number[]) => {
      const out: number[] = []
      VertexData.ComputeNormals(points, this.indices, out)
      for (let i = 0; i < this.seams.length; i += 2) {
        const a = this.seams[i] * 3,
          b = this.seams[i + 1] * 3
        for (let k = 0; k < 3; k++) out[a + k] = out[b + k] = (out[a + k] + out[b + k]) * 0.5
      }
      return out
    }
    const drawn = this.points.map((v, i) => v + this.flex[Math.floor(i / 3) * 4 + (i % 3)])
    const restNormals = normals(this.points)
    const drawNormals = normals(drawn)
    const vertices = this.gloves.reduce((n, g) => n + g.skin.positions.length / 3, this.points.length / 3)
    const triangles = this.gloves.reduce((n, g) => n + g.skin.indices.length, this.indices.length)
    const positions = new Float32Array(vertices * 3)
    const indices = vertices < 65536 ? new Uint16Array(triangles) : new Uint32Array(triangles)
    const normal = new Float32Array(vertices * 3)
    const drawnNormal = new Float32Array(vertices * 3)
    const colors = new Float32Array(vertices * 4)
    const uvs = new Float32Array(vertices * 2)
    const flex = new Float32Array(vertices * 4)
    const tailoring = new Float32Array(vertices * 3)
    positions.set(this.points)
    indices.set(this.indices)
    normal.set(restNormals)
    drawnNormal.set(drawNormals)
    colors.set(this.colors)
    uvs.set(this.uv)
    flex.set(this.flex)
    tailoring.set(this.tailoring)
    let start = this.points.length / 3,
      next = this.indices.length
    // Add the pressure offsets to the nock travel. The same pull weight
    // interpolates the pressure-corrected normals in the vertex shader.
    for (const { skin, origin, draw, shade } of this.gloves) {
      for (let i = 0; i < skin.indices.length; i++) indices[next++] = start + skin.indices[i]
      normal.set(skin.normals, start * 3)
      drawnNormal.set(skin.loadedNormals, start * 3)
      uvs.set(skin.uv, start * 2)
      tailoring.set(skin.traits, start * 3)
      for (let i = 0; i < skin.positions.length / 3; i++) {
        const k = 3 * i,
          weight = skin.traits[k + 1],
          j = 3 * (start + i),
          m = 4 * (start + i)
        positions[j] = skin.positions[k] + origin.x
        positions[j + 1] = skin.positions[k + 1] + origin.y
        positions[j + 2] = skin.positions[k + 2] + origin.z
        flex[m] = skin.pressure[k]
        flex[m + 1] = skin.pressure[k + 1]
        flex[m + 2] = (draw ? drawZ : 0) + skin.pressure[k + 2]
        flex[m + 3] = draw ? 20 + hide : hide
        colors[m] = 0.307 + 0.064 * weight
        colors[m + 1] = 0.166 + 0.04 * weight
        colors[m + 2] = 0.123 + 0.021 * weight
        colors[m + 3] = weight
        tailoring[j] *= shade(skin.positions[k], skin.positions[k + 1], skin.positions[k + 2])
        tailoring[j + 1] = 1
      }
      start += skin.positions.length / 3
    }
    return { positions, indices, normals: normal, colors, uvs, drawnNormal, flex, tailoring }
  }

  static mesh(scene: Scene) {
    finishPrime?.(false)
    cachedBow ??= new BowGeometry().buffers()
    prepared.clear()
    // Only CPU arrays survive a rematch. Each scene owns fresh GPU buffers.
    const { drawnNormal, flex, tailoring, ...attributes } = cachedBow
    const data = Object.assign(new VertexData(), attributes)
    const mesh = new Mesh('first person recurve', scene)
    data.applyToMesh(mesh)
    mesh.setVerticesData('drawnNormal', drawnNormal, false, 3)
    mesh.setVerticesData('flex', flex, false, 4)
    mesh.setVerticesData('tailoring', tailoring, false, 3)
    return mesh
  }
}
const white = 0xffffff

export class ViewBow {
  private mesh: Mesh
  private material: ShaderMaterial
  private owned: Texture[] = []
  private matrix = Matrix.Identity()
  private readonly wrist = Matrix.Identity()
  private grip = new V()
  private previous = -1
  private raised = 0
  private previousCharge = 0
  private releaseCharge = 0
  private letDownFrom = 0
  private letDownAt = -1
  private readonly inertia = new HandInertia()

  constructor(
    scene: Scene,
    private readonly light: Lighting,
  ) {
    this.mesh = BowGeometry.mesh(scene)
    this.mesh.alwaysSelectAsActiveMesh = true
    this.mesh.isPickable = false
    this.mesh.applyFog = false
    this.mesh.setEnabled(false)
    this.material = new ShaderMaterial(
      'bow in hand',
      scene,
      { vertexSource, fragmentSource },
      {
        attributes: ['position', 'normal', 'drawnNormal', 'color', 'uv', 'flex', 'tailoring'],
        uniforms: [
          'projection',
          'view',
          'moon',
          'handSun',
          'beacons',
          'handColors',
          'pose',
          'wrist',
          'grip',
          'pull',
          'energy',
          'handPull',
          'gripPressure',
          'raised',
          'recoil',
          'uncurl',
          'loaded',
          'claw',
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

  render(actor: Actor, time: number, mix: number, carry = STILL_HANDS) {
    const visible = mix > 0 && actor.hp > 0
    this.mesh.setEnabled(visible)
    const elapsed = time - this.previous
    const dt = clamp(elapsed, 0, 0.1)
    this.previous = time
    const charge = clamp(actor.charge / MAX_CHARGE, 0, 1)
    // Stagger also locks the attack button. Only an actual shot can set
    // the string vibrating or remove the arrow from the drawing hand.
    const recovery = actor.cooldown && carry.shotTime !== undefined
      ? clamp(COOLDOWN - (time - carry.shotTime), 0, COOLDOWN) : actor.cooldown
    const age = COOLDOWN - recovery
    // A cancellation keeps the nock in the finger pads and the string
    // under control. Only the hand travels back gradually. Charge, light
    // and any subsequent release always use the current simulation value.
    if (!actor.hp || recovery || elapsed < 0 || elapsed > .16) this.letDownFrom = 0
    else if (!actor.charging && !charge && this.previousCharge) {
      this.letDownFrom = this.previousCharge
      this.letDownAt = time - dt
    }
    const letDown = this.letDownFrom * (1 - ease((time - this.letDownAt) / (.081 + .105 * this.letDownFrom)))
    const draw = Math.max(charge, letDown)
    if (!recovery) this.releaseCharge = 0
    else if (this.previousCharge > 0) this.releaseCharge = this.previousCharge
    this.previousCharge = charge
    this.raised += ((actor.charging || age < .11 ? 1 : letDown) - this.raised) * (1 - Math.exp(-dt * 19))
    this.inertia.sample(actor, time)
    if (!visible) return
    this.material.setArray4('beacons', this.light.handLamps)
    this.material.setArray3('handColors', this.light.handColors)
    this.material.setFloat('handSun', this.light.handSun)

    const { moving, stride, lateral, depth } = carry
    const motion = moving * (1 - 0.58 * this.raised)
    const relax = recovery ? this.releaseCharge * Math.exp(-30 * age) * Math.cos(77 * age) : 0
    // Let go quickly, then fold the drawing wrist back in a longer arc.
    // A short flick carries less energy than a release from the cheek.
    const release = .63 + .37 * this.releaseCharge
    const recoil = release * ease(age / .096) * (1 - ease((age - .096) / (COOLDOWN - .096)))
    const snap = release * ease(age / .024) * (1 - ease((age - .024) / .068))
    // Sweep the point down beyond the lower frame, then bring it up
    // together with the wrist. The fingertips close before the next nock
    // enters view. The handoff and the ready pose both have zero slope.
    const pickup = .112
    const closed = ease((age - .034) / (pickup - .034))
    const loaded = ease((age - pickup) / (COOLDOWN - pickup))
    const handPull = draw + this.releaseCharge * (1 - loaded)
    if (recovery) {
      const reach = closed * (1 - loaded)
      const angle = .71 * reach
      const anchor = nockZ + drawZ * handPull
      Matrix.RotationXToRef(angle, this.wrist)
      const c = this.wrist.m[5], s = this.wrist.m[6]
      // The shaft has to pass around the supporting thumb before seating
      // on the rest. Peak sideways sweep is 64 mm, tapering at both ends.
      const sweep = .064 * 4 * loaded * (1 - loaded)
      this.wrist.setTranslationFromFloats(
        .14 * recoil + .095 * reach + sweep,
        -.21 * recoil - .308 * reach + restY * (1 - c) + anchor * s,
        -.20 * recoil + .04 * reach + anchor * (1 - c) - restY * s,
      )
    } else if (!this.wrist.isIdentity()) Matrix.IdentityToRef(this.wrist)
    const tension = 1 - .81 * draw
    const breath = Math.cos(time * 3) * tension
    const flinch = Math.abs(lateral) + Math.abs(depth)
    const raised = this.raised
    // Keep the grip, arrow and release motion visible when drawing through
    // a fast turn. Use the existing arm lift so re-aiming stays continuous.
    // Let the empty grip descend after release even while the drawing
    // arm is still high. Leave the nock, pull and recoil clocks untouched.
    const supportWeight = recovery ? 1 - clamp(age / .1, 0, 1) : ease(draw / .7)
    const lower = Math.min(1 - clamp(mix, 0, 1), .75 - .33 * raised * supportWeight) ** 2
    // Brace against the cheek as the string comes under load. Keep the
    // nock seated in the same local hand, even while the elbow recovers.
    const drift = (1 - .96 * ease(draw)) * mix
    const x = this.inertia.x * drift, y = this.inertia.y * drift, z = this.inertia.z * drift
    const tuck = (carry.evade ?? 0) * mix * (1 - raised)
    this.grip.set(
      -.31 + .149 * raised + .014 * Math.sin(stride - .53) * motion - .18 * lower + .018 * lateral + x - .016 * tuck,
      -0.24 +
        0.081 * raised +
        0.009 * motion * Math.cos(2 * stride - 1.06) +
        0.003 * breath + .009 * snap - .013 * flinch -
        1.22 * lower + y - .054 * tuck,
      .916 + .034 * raised + .024 * recoil + .021 * depth + .011 * snap + z - .039 * tuck,
    )
    Matrix.RotationYawPitchRollToRef(
      .04 + .015 * raised + x * .65,
      .15 - .2 * raised - .11 * recoil - .025 * snap + .019 * depth - .76 * y,
      -.36 + .27 * raised - .25 * lower + .028 * snap - .038 * lateral + .008 * breath - 1.37 * x - .118 * tuck,
      this.matrix,
    )
    this.material.setMatrix('pose', this.matrix)
    this.material.setMatrix('wrist', this.wrist)
    this.material.setVector3('grip', this.grip)
    this.material.setFloat('raised', raised)
    this.material.setFloat('pull', draw + relax)
    this.material.setFloat('energy', charge)
    // Keep the grip closed through the initial shock. The knuckles
    // unload later than the vibrating string, without moving the riser.
    const pressure = recovery ? this.releaseCharge * (1 - ease((age - .024) / .12)) : draw
    this.material.setFloat('gripPressure', pressure)
    this.material.setFloat('handPull', handPull)
    this.material.setFloat('recoil', recoil)
    this.material.setFloat('uncurl', 1 - closed)
    this.material.setFloat('loaded', loaded)
    this.material.setFloat('claw', Number(actor.claw))
  }

  dispose() {
    this.mesh.setEnabled(false)
    this.mesh.dispose()
    this.material.dispose()
    for (const map of this.owned) map.dispose()
  }
}
