import medal from './glsl/medal.glsl?raw'
import { meterFor } from './LightMeter'
import { Constants } from '@babylonjs/core/Engines/constants'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture'
import { Quaternion } from '@babylonjs/core/Maths/math.vector'
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import '@babylonjs/core/Shaders/ShadersInclude/instancesDeclaration'
import '@babylonjs/core/Shaders/ShadersInclude/instancesVertex'
import type { Scene } from '@babylonjs/core/scene'
import { ORB_CAP, POWER_KINDS, POWERS, VISION } from '../config/balance'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distanceSq } from '../core/math'
import { hasLineOfSight } from '../core/collision'
import type { Maze, Vec2, Vec3 } from '../core/types'
import { paths } from '../ui/icons'
import { Batch } from './Batch'
import { lunarShadow } from './Eclipse'
import { crystalPose, orbPose } from './Crystal'
import { moonDirection, skyFrame, reflection } from './Sky'
import type { Texture } from '@babylonjs/core/Materials/Textures/texture'

const glyphColumns = 2 ** Math.ceil(Math.log2(POWER_KINDS.length))
const colors = POWER_KINDS.map((key) => Number.parseInt(POWERS[key].color.slice(1), 16))

// The float32 instance slot has room for the glyph and a local lamp
// probe. X/Z are signed in 4 cm steps, Y is in 2 cm steps above 2.30 m.
// Zero means the faces see no lantern. Leave the halo's phase untouched.
export function relicProbe(maze: Maze, lamps: readonly Vec3[], p: Vec2) {
  let range = 4.6 ** 2
  let probe = 0
  for (const lamp of lamps) {
    const dx = lamp.x - p.x, dz = lamp.z - p.z
    const d = dx * dx + dz * dz
    if (d >= range || !hasLineOfSight(maze, p, lamp)) continue
    range = d
    const x = Math.round(dx * 25) + 128
    const z = Math.round(dz * 25) + 128
    const y = clamp(Math.round((lamp.y - 2.3) * 50), 0, 15)
    probe = x + 256 * (z + 256 * y)
  }
  return probe
}

// The six planes of the girdle and the twelve sloping faces are also used
// by the internal ray trace. Duplicate vertices preserve the sharp edges.
function cutQuartz(scene: Scene) {
  const mesh = new Mesh('crystals', scene)
  const data = new VertexData()
  const positions: number[] = [],
    indices: number[] = [],
    normals: number[] = []
  const point = (i: number, y: number) => {
    const a = (i * Math.PI) / 3
    return [Math.cos(a) * 0.23, y, Math.sin(a) * 0.23]
  }
  const face = (...corners: number[][]) => {
    const start = positions.length / 3
    for (const p of corners) positions.push(...p)
    for (let i = 2; i < corners.length; i++) indices.push(start, start + i - 1, start + i)
  }
  for (let i = 0; i < 6; i++) {
    const a = point(i, -0.08),
      b = point(i + 1, -0.08)
    const c = point(i, 0.1),
      d = point(i + 1, 0.1)
    face(a, b, d, c)
    face(c, d, [0, 0.43, 0])
    face(b, a, [0, -0.38, 0])
  }
  VertexData.ComputeNormals(positions, indices, normals)
  Object.assign(data, { positions, indices, normals })
  data.applyToMesh(mesh)
  return mesh
}

// Share one high-contrast glyph atlas between all powers. No individual
// billboard meshes: the glass shader projects the glyph onto the lens.
function symbols(scene: Scene) {
  const size=256
  const atlas = new DynamicTexture('power symbols', { width: glyphColumns * size, height: size }, scene, true)
  const ctx = atlas.getContext() as CanvasRenderingContext2D
  ctx.lineJoin = ctx.lineCap = 'round'
  POWER_KINDS.forEach((key, i) => {
    ctx.save()
    ctx.translate(i*size,0)
    ctx.scale(size/24,size/24)
    const path = new Path2D(paths[key])
    // The thin, dark undercut and the bevel are separate masks. The
    // crystal provides their colours, including reflected sky and lamp.
    // Store the bevel's cross-section directly in the coloured channels.
    // A continuous height profile keeps the stroke round in macro shots.
    for(let j=0;j<=22;j++){
      const r=1-j/22
      const metal=clamp((.89-r)*7.4,0,1)
      const dome=Math.sqrt(Math.max(0,1-r*r*1.20))
      const polish=clamp((.67-r)*9,0,1)
      ctx.strokeStyle='rgb('+[dome,metal,polish].map(v=>Math.round(255*v)).join(',')+')'
      ctx.lineWidth=.065+2.62*r
      ctx.stroke(path)
    }
    ctx.restore()
  })
  atlas.update(false)
  return atlas
}

const vertexSource = `
precision highp float;
attribute vec3 position;
attribute vec3 normal;
#include<instancesDeclaration>
uniform mat4 viewProjection, view;
uniform vec3 cameraPosition;
varying vec3 local, pos, N, tint;
varying vec3 origin;
varying vec2 axis;
varying float tag, spin;
varying vec4 lampProbe;
void main() {
  #include<instancesVertex>
  tint = vec3(1.);
  spin = 0.;
  #ifdef INSTANCESCOLOR
    tint = instanceColor.rgb;
    spin = instanceColor.a;
  #endif
  mat3 basis = mat3(finalWorld);
  origin = finalWorld[3].xyz;
  axis = normalize(basis[0].xz);
  local = position;
  N = normal;
  pos = (finalWorld * vec4(position, 1.)).xyz;
  tag = 0.;
  #ifdef HALO
    // The third axis of these flat instances encodes light intensity.
    tag = length(basis[2]);
    if (tag < .2) {
      vec3 right = vec3(view[0].x, view[1].x, view[2].x);
      vec3 up = vec3(view[0].y, view[1].y, view[2].y);
      pos = origin + right * position.x * length(basis[0]) + up * position.y * length(basis[1]);
    }
  #endif
  lampProbe = vec4(0.);
  #if !defined(HALO) && defined(INSTANCESCOLOR)
    tag = mod(spin, ${glyphColumns}.0);
    float code = floor(spin / ${glyphColumns}.0);
    if (code > 0.) {
      vec2 dxz = (mod(vec2(code, floor(code / 256.)), 256.) - 128.) * .04;
      vec3 delta = vec3(dxz.x, 2.3 + floor(code / 65536.) * .02 - origin.y, dxz.y);
      float falloff = max(0., 1. - dot(delta, delta) / (4.6 * 4.6));
      lampProbe = vec4(delta, falloff * falloff);
    }
  #endif
  gl_Position = viewProjection * vec4(pos, 1.);
}
`

const shared = `
precision highp float;
varying vec3 local, pos, N, tint, origin;
varying vec2 axis;
varying float tag, spin;
varying vec4 lampProbe;
uniform vec2 exposureGain;
uniform vec3 cameraPosition, moon, haze;
uniform float seconds;
uniform vec2 viewSize;
uniform float focus;

// Keep the sightline readable through nearby glass. This only changes optical
// density, never the pickup size, world position, or the minimap's visibility.
float density(float d){
  vec2 delta=(gl_FragCoord.xy-.5*viewSize)/viewSize.y;
  // The holding hand sits below and left of the crosshair. Looking along
  // the bow should never fill that corridor with the nearest ability orb.
  vec2 hand=vec2(-.084,-.106)*focus;
  vec2 nearest=hand*clamp(dot(delta,hand)/max(.0001,dot(hand,hand)),0.,1.);
  float centre=1.-smoothstep(.028,.145,length(delta-nearest));
  float alpha = .96-centre*(.36+.37*focus)*(1.-smoothstep(6.,14.,d));
  // Fade the entire sphere, including the glyph and rim, when a nearby
  // pickup spans the sight line. Per-fragment fading alone left a bright
  // ring over the drawing hand and half of an enlarged symbol below it.
  #ifdef POWER
    float nearGlass = smoothstep(1.9,4.6,length(cameraPosition-origin));
    alpha *= mix(.01+.21*(1.-focus),1.,nearGlass);
  #endif
  return alpha;
}

float sat(float x) { return clamp(x, 0., 1.); }
vec3 worldRay(vec3 r) {
  return vec3(axis.x*r.x - axis.y*r.z, r.y, axis.y*r.x + axis.x*r.z);
}
#ifndef HALO
const float PI=3.14159265;
${reflection}
#endif
vec3 illumination(vec3 r) {
  // Individual facets catch either a bright strip of sky, dark stone, or a
  // warm lantern. Keep the moon as a small highlight rather than a wash.
  float parapet = .24 + .035*floor(2.5*sin(r.x*15.+r.z*11.));
  vec3 sky = mix(vec3(.008,.016,.032), vec3(.27,.43,.64), smoothstep(parapet,parapet+.08,r.y));
  float rim = exp(-abs(r.y-parapet)*62.);
  float silver = pow(sat(dot(r,moon)), 164.);
  vec3 wick = lampProbe.xyz + (origin - pos);
  float alignment = sat(dot(r, wick) * inversesqrt(max(.001, dot(wick,wick))));
  float warm = lampProbe.w * (pow(alignment, 86.) * 2.4 + .21 * pow(alignment, 9.));
  return sky + vec3(.35,.58,.71)*rim + vec3(3.2,4.5,5.)*silver + vec3(1.8,.76,.18)*warm;
}
vec4 finishGlass(vec3 c, float d) {
  c = pow(1.-exp(-max(c,vec3(0.))*exposureGain.x),vec3(.72));
  return vec4(mix(c,haze,1.-exp(-.00084*d*d)),density(d));
}
`

const quartz =
  shared +
  `
const float H = .19918584; // 0.23 * cos(pi / 6)
void planeHit(vec3 p, vec3 r, vec3 n, float h, inout vec4 hit) {
  float den = dot(n,r);
  float t = (h-dot(p,n))/max(.00001, den);
  if (den > .00001 && t > .00001 && t < hit.w) hit = vec4(n,t);
}

vec4 intersectCut(vec3 p, vec3 r) {
  vec4 hit = vec4(0.,1.,0.,2.);
  vec2 side = vec2(.8660254,.5);
  for (int i=0; i<6; ++i) {
    planeHit(p,r,vec3(side.x,0.,side.y),H,hit);
    planeHit(p,r,vec3(side.x,H/.33,side.y),H*.43/.33,hit);
    planeHit(p,r,vec3(side.x,-H/.30,side.y),H*.38/.30,hit);
    side = mat2(.5,.8660254,-.8660254,.5) * side;
  }
  return vec4(normalize(hit.xyz),hit.w);
}

vec3 transmit(vec3 r, vec3 n, float ior) {
  vec3 ray = refract(r,-n,ior);
  if (dot(ray,ray) < .1) ray = reflect(r,n);
  return illumination(worldRay(ray));
}

float inclusionNoise(vec2 uv) {
  vec2 cell = floor(uv);
  vec2 u = fract(uv);
  u = u*u*(3.-2.*u);
  vec4 corners = dot(cell,vec2(43.13,79.47)) + vec4(0.,43.13,79.47,122.60);
  vec4 grains = fract(sin(corners)*1273.14);
  return mix(mix(grains.x,grains.y,u.x),mix(grains.z,grains.w,u.x),u.y);
}

void main() {
  vec3 viewDir = cameraPosition - pos;
  float d = max(.001,length(viewDir));
  vec3 V = vec3(dot(axis,viewDir.xz),viewDir.y,dot(vec2(-axis.y,axis.x),viewDir.xz)) / d;
  vec3 n = normalize(N);
  vec3 r = refract(-V,n,1./1.53);
  vec4 hit = intersectCut(local,r);
  vec3 p = local + r*hit.w;
  float travel = hit.w;
  // At the critical angle refract returns zero. Follow one internal
  // reflection to the opposite pavilion instead of leaving a black patch.
  if (dot(r,hit.xyz) < .757) {
    r = reflect(r,hit.xyz);
    hit = intersectCut(p,r);
    p += r*hit.w;
    travel += hit.w;
  }
  vec3 spectrum = vec3(transmit(r,hit.xyz,1.512).r,
                       transmit(r,hit.xyz,1.530).g,
                       transmit(r,hit.xyz,1.554).b);
  float facet = sat(dot(worldRay(hit.xyz),moon)*.72+.45);
  float glint = pow(sat(dot(worldRay(reflect(r,hit.xyz)),moon)),40.);
  vec3 reflectionRay = worldRay(reflect(-V,n));
  vec3 reflection = skyReflection(reflectionRay,1.15,illumination(reflectionRay));
  float fresnel = .044 + .956 * pow(1.-sat(dot(n,V)),5.);
  // Fine inclusions cross the interior along oblique cleavage planes.
  // Their apparent positions shift as the view refracts through the cut.
  vec3 q = mix(local,p,.78);
  vec2 grain = vec2(q.x+q.z*.46,q.y-q.x*.36);
  float fleck = inclusionNoise(grain*36.);
  float fissure = dot(q,vec3(.71,-.35,.48)) + .055*(inclusionNoise(grain*13.)-.5);
  float inclusion = exp(-136.*abs(fissure)) * smoothstep(.32,.88,fleck);
  vec3 absorption = exp(-travel * (1.14 + 7.1 * (1.-tint)));
  // Oblique internal highlights follow the refracted ray rather than rings
  // at fixed heights around the stone.
  float caustic = dot(p,vec3(.62,.41,-.57)) + dot(r,vec3(.04,-.14,.08));
  float beam = exp(-55.*abs(caustic)) * (.12+.58*facet);
  vec3 core = tint*tint*(.057 + .33*facet*facet + beam + .1*exp(-12.*length(local.xz)));
  core += absorption * (spectrum*1.55 + glint*2.38 + tint*.05);
  // Stop a large facet from becoming a featureless emissive tile. A
  // needle of light travels from the crown into the lower pavilion.
  float lens=exp2(-73.*abs(p.x+.23*p.y+.48*p.z));
  core*=.62+.38*smoothstep(.02,.24,abs(p.z-.51*p.y));
  core+=lens*(.29+.78*facet)*mix(tint,vec3(.78,.97,1.),.43);
  core += mix(tint,vec3(1.),.28)*inclusion*.54;
  vec3 color = mix(core,reflection + tint*.28,fresnel);
  color += reflection*.19;
  // Distance to the two inclined ribs and to the girdle on this face.
  // Use a pixel footprint instead of a fixed-width white wireframe.
  vec2 radial = normalize(n.xz);
  float radius = max(.0, dot(local.xz,radial));
  float rib = radius*.57735 - abs(dot(local.xz,vec2(-radial.y,radial.x)));
  float joint = min(abs(local.y-.10),abs(local.y+.08));
  float edge = max(.0,min(rib,joint));
  float pixel = max(.0001, fwidth(edge));
  float bevel = (1.-smoothstep(.001,.004+pixel*.88,edge)) * min(1.,.016/pixel);
  vec3 W = worldRay(n);
  float sky = sat(.34+.66*dot(W,moon));
  // A broad, pale reflection from the sky opposite the main light. The
  // specular streak crosses each face only at grazing angles to the opening.
  vec3 reflected = worldRay(reflect(-V,n));
  float window = exp(-18.*abs(reflected.y-.37)) * sat(.61+.39*reflected.z);
  vec3 pale = mix(tint,vec3(1.),.64);
  color += pale * ((.20+sky*1.95)*bevel + 1.6*window);
  color += tint * (.39 + .32*facet) * exp(-13.*abs(caustic));
  color += pale * (glint*.62 + .59*pow(sat(dot(W,moon)),22.));
  gl_FragColor = finishGlass(color*mix(.854,1.21,smoothstep(5.,14.,d)),d);
}
`

const lens =
  shared +
  `
${medal}
uniform sampler2D symbols;
void main() {
  vec3 V = cameraPosition-pos;
  float d = max(.001,length(V));
  V /= d;
  vec3 n = normalize(N);
  vec3 front = normalize(cameraPosition-origin);
  vec3 right = normalize(cross(front,vec3(0.,1.,.0001)));
  vec3 up = cross(right,front);
  vec2 q = vec2(dot(n,right), dot(n,up));
  float facing = sat(dot(n,V));
  float rim = pow(1.-facing,2.6);
  vec3 R = reflect(-V,n);
  vec3 refracted = refract(-V,n,.685);
  vec3 other = normalize(n + 1.58*refracted);
  float arc = .22*sin(5.*other.x+seconds*1.1) + .25*sin(4.*other.z-seconds);
  arc += .035*sin(other.y*37.+other.z*16.+arc*7.);
  float filament = exp(-42.*abs(other.y-arc-.1));
  float plume = pow(sat(sin(13.*other.y+arc*11.+seconds*1.28)),8.);
  float crescent = exp(-58.*abs(facing-.42));
  float spec = pow(sat(dot(R,normalize(vec3(-.62,.68,-.4)))),110.);
  vec3 c = tint*tint*(.145 + .39*(1.-facing) + .82*filament + .35*plume + .58*crescent);
  vec3 sky = skyReflection(R,1.7,illumination(R));
  c += sky*(.73+rim) + vec3(2.6)*spec + rim*(tint + vec3(.27));
  c += illumination(refracted)*(.16 + .48*tint);
  c += .34*tint*pow(sat(-q.y),3.);
  // Project the inlay below the curved glass. Refraction compresses the
  // strokes towards the edge and makes the relief respond to eye angle.
  float dist=length(cameraPosition-origin);
  vec2 engrave=inlayPoint(n,refracted,front,right,dist,q);
  vec2 lens=engrave*(1.+.23*dot(engrave,engrave));
  float grain=1.-smoothstep(4.,9.,dist);
  float leaf=smoothstep(.27,.57,length(engrave))*grain;
  c+=goldLeaf(n+refracted*.34,R,leaf,12.);
  c+=goldLeaf(n+refracted*.85,R,leaf*.78,16.7);
  vec2 tile=lens*vec2(.895,-.895)+.5;
  vec2 decal=vec2((tag + clamp(tile.x,.005,.995))/${glyphColumns}.0,clamp(tile.y,.01,.99));
  vec4 glyph=texture2D(symbols,decal);
  float mask = 1.-smoothstep(.47,.5,max(abs(tile.x-.5),abs(tile.y-.5)));
  float r=length(engrave), pixel=max(.004,fwidth(r));
  float bezel=1.-smoothstep(.004,.013+pixel,abs(r-.67));
  float engraving=1.-smoothstep(.005,.024+pixel,abs(r-.709));
  float theta=atan(engrave.y,engrave.x+.00001);
  float facets=.5+.5*cos(theta*32.);
  float cut=smoothstep(.26,.87,.5+.5*sin(theta*2.+.27*seconds+tag));
  vec3 brass=mix(vec3(.167,.066,.017),vec3(.85,.55,.24),cut);
  vec3 reflection=mix(sky,illumination(R),.48);
  vec3 inlay=brass+reflection*.62+mix(tint,vec3(1.),.55)*.35;
  float gap=smoothstep(.04,.16,abs(cos(4.*theta+.1*tag)));
  float ring=(bezel+.75*engraving*facets)*.77*(1.-smoothstep(.04,.14,pixel))*gap;
  float crimp=1.-smoothstep(.022,.026+pixel,length(vec2(r-.687,.33*cos(4.*theta+.1*tag))));
  ring=max(ring,.86*crimp*(1.-smoothstep(.03,.095,pixel)));
  c*=1.-.27*grain*smoothstep(.012,.034,r-.65)*(1.-smoothstep(.035,.085,r-.65));
  c=mix(c,inlay,ring);
  vec2 texel=vec2(1./(${glyphColumns}.0*256.),1./256.);
  vec2 slope=vec2(texture2D(symbols,decal-texel*vec2(2.,0.)).r-texture2D(symbols,decal+texel*vec2(2.,0.)).r,
                  texture2D(symbols,decal+texel*vec2(0.,2.)).r-texture2D(symbols,decal-texel*vec2(0.,2.)).r);
  vec3 reliefN=normalize(front+3.35*(slope.x*right+slope.y*up));
  vec3 reflected=illumination(reflect(-V,reliefN));
  float bevel=sat(.46+.41*dot(reliefN,right*-.46+up*.81+moon*.67));
  float glint=pow(sat(.43+.64*dot(normalize(vec3(-.4,.47,.65)),R)),14.);
  float brushed=.52+.35*glyph.r+.19*bevel;
  float incise=sin(engrave.x*238.+9.4*sin(engrave.y*11.5))*grain;
  vec3 metal=mix(vec3(.87,.49,.21),vec3(.91,.783,.46),glyph.b);
  vec3 relief=brushed*metal*(.24+bevel*1.24+reflected*1.64)+.22*glint;
  relief+=mix(tint,vec3(1.),.72)*(.15+.04*incise+.66*(1.-grain));
  vec3 recess=.24*c+.056*tint+.041*reflection;
  vec3 stamp=mix(recess,relief,glyph.g);
  float visible=glyph.a*mask*(1.-smoothstep(16.,28.,d))*smoothstep(.14,.75,density(d));
  c=mix(c,stamp,visible*(1.-.52*rim));
  c+=sky*visible*.08;
  c+=vec3(.81,.91,1.)*(.08+.34*rim)*glint;
  gl_FragColor=finishGlass(c,d);
}
`

const halo =
  shared +
  `
void main() {
  vec2 p = local.xy*2.;
  float r2 = dot(p,p);
  float glow;
  if (tag < .2) {
    vec2 a = abs(p);
    float nearFade = smoothstep(1.2,4.8,length(cameraPosition-pos));
    glow = nearFade * (.52*exp(-11.*r2) + .19*exp(-28.*min(a.x,a.y)-2.8*max(a.x,a.y)));
  } else {
    // Intersecting bands of refracted light turn at the angular speed of
    // their parent gem. Break up the edges where the wet paving is uneven.
    float wave = .039*sin(19.*p.x+sin(16.*p.y)) + .022*sin(21.*p.y);
    float phase = spin;
    vec2 v = vec2(cos(phase),sin(phase));
    vec2 q = vec2(dot(p,v),dot(p,vec2(-v.y,v.x)));
    float ridge = max(abs(q.x),dot(abs(q),vec2(.5,.866)));
    float caustic = exp(-47.*abs(ridge-.365-wave)) + .76*exp(-61.*abs(ridge-.216+wave));
    float shard = pow(.5+.5*sin(q.x*18.+q.y*5.),4.);
    glow = tag*(.072*exp(-3.6*r2)+.14*exp(-13.*r2)+.22*caustic*(.21+shard));
  }
  float falloff = exp(-.0013*dot(pos-cameraPosition,pos-cameraPosition));
  gl_FragColor = vec4(tint,falloff*glow*(1.-smoothstep(.55,1.,r2)));
}
`

export class Relics {
  private readonly gems: Batch<ShaderMaterial>
  private readonly orbs: Batch<ShaderMaterial>
  private readonly glints: Batch<ShaderMaterial>
  private readonly flat = Quaternion.RotationYawPitchRoll(0, Math.PI / 2, 0)

  constructor(
    private scene: Scene,
    private game: GameSimulation,
    glow: GlowLayer,
    horizon: Texture,
    private lamps: readonly Vec3[],
  ) {
    const moon = moonDirection(game.entrance.yaw)
    const shader = (name: string, fragmentSource: string) => {
      const mat = new ShaderMaterial(
        name,
        scene,
        { vertexSource, fragmentSource },
        {
          attributes: ['position', 'normal'],
          uniforms: [
            'world',
            'view',
            'viewProjection',
            'cameraPosition',
            'moon',
            'haze',
            'seconds',
            'viewSize',
            'focus',
            'skyFrame',
          ],
          defines: [name],
          samplers: name === 'POWER' ? ['symbols', 'skyImage'] : name === 'QUARTZ' ? ['skyImage'] : [],
          needAlphaBlending: true,
        },
      )
      if (name !== 'HALO') {
        mat.setTexture('skyImage', horizon)
        mat.setVector4('lunarShadow',lunarShadow(scene))
        mat.setVector2('exposureGain',meterFor(scene).gain)
        mat.setArray4('skyFrame', [...skyFrame])
      }
      mat.setVector3('moon', moon)
      mat.setColor3('haze', scene.fogColor)
      return mat
    }
    this.gems = new Batch(cutQuartz(scene), shader('QUARTZ', quartz), 256)
    this.orbs = new Batch(
      CreateSphere('orbs', { diameter: 0.82, segments: 20 }, scene),
      shader('POWER', lens),
      ORB_CAP,
    )
    this.orbs.mat.setTexture('symbols', symbols(scene))
    this.glints = new Batch(CreatePlane('relic-halo', {}, scene), shader('HALO', halo), 512)
    this.glints.mat.disableDepthWrite = true
    this.glints.mat.backFaceCulling = false
    this.glints.mat.alphaMode = Constants.ALPHA_ADD
    glow.addIncludedOnlyMesh(this.gems.mesh)
    // The sphere already has a glowing rim and ground caustic. The
    // generic glow pass would still draw a solid disk at zero opacity.
  }

  private dust(p: Vec3, phase: number, size: number, color: number, intensity: number) {
    const range = distanceSq(this.game.actors[0], p)
    if (range > 26 * 26) return
    this.glints.slot = phase * (intensity < 1.1 ? 0.48 : -0.2)
    this.glints.add({ x: p.x, y: 0.02, z: p.z }, size, size, intensity, color, this.flat)
    const count = range < 6 ? 1 : range < 144 ? 4 : 2
    for (let i = 0; i < count; i++) {
      const angle = phase * (0.32 + 0.08 * i) + i * 2.4
      const u = (phase * 0.21 + i * 0.62) % 1
      const r = size * (0.19 + 0.074 * Math.sin(angle))
      const s = (0.096 + 0.046 * (i % 3)) * Math.sin(u * Math.PI) * Math.min(1, size)
      if (s < 0.005) continue
      const point = { x: p.x + r * Math.cos(angle), y: p.y - 0.48 + u, z: p.z + r * Math.sin(angle) }
      this.glints.add(point, s, s, 0.1, color)
    }
  }

  private probes = new WeakMap<Vec2, Vec2 & { slot: number }>()
  relight() {this.probes=new WeakMap()}

  private probe(p: Vec2) {
    if (distanceSq(this.game.actors[0], p) > VISION ** 2) return 0
    // Only attraction and scatter move a gem horizontally. The shader
    // accounts for the vertical bob without another visibility query.
    let cached = this.probes.get(p)
    if (!cached) {
      cached = { x: NaN, z: NaN, slot: 0 }
      this.probes.set(p, cached)
    }
    if (cached.x !== p.x || cached.z !== p.z) {
      cached.x = p.x
      cached.z = p.z
      cached.slot = glyphColumns * relicProbe(this.game.maze, this.lamps, p)
    }
    return cached.slot
  }

  following?:Vec3
  render() {
    const t = this.game.time
    const engine = this.scene.getEngine()
    for (const batch of [this.orbs, this.gems]) {
      batch.mat.setArray2('viewSize', [engine.getRenderWidth(), engine.getRenderHeight()])
      batch.mat.setFloat('focus', clamp(this.game.actors[0].charge / 0.38, 0, 1))
    }
    for (const c of this.game.crystals) {
      const p = crystalPose(c, t)
      const { phase, color } = p
      const eye = this.scene.activeCamera?.position
      const near = eye ? clamp((Math.sqrt(distanceSq(eye, c)) - 0.41) / (c.natural ? 1.63 : 2.6), 0, 1) : 1
      let attenuation = near * near * (3 - 2 * near)
      // Do not let a hand-sized crystal fill the lens as it passes
      // directly between the moving camera and the arrowhead.
      if(eye && this.following) {
        const a=this.following
        const dx=a.x-eye.x,dy=a.y-eye.y,dz=a.z-eye.z
        const x=p.x-eye.x,y=p.y-eye.y,z=p.z-eye.z
        const u=clamp((x*dx+y*dy+z*dz)/Math.max(.01,dx*dx+dy*dy+dz*dz),0,1)
        const r=Math.hypot(x-u*dx,y-u*dy,z-u*dz)
        const f=clamp((r-.21)/.75,0,1)
        attenuation*=.12+.88*f*f*(3-2*f)
      }
      const recalled = c.pull && (c.natural || c.age>=.35)
      const scale = p.scale * attenuation * (recalled?.68:1)
      if (scale < 0.005) continue
      this.gems.slot = this.probe(c)
      this.gems.add(p, scale, scale, scale, color, Quaternion.RotationYawPitchRoll(phase * 0.48, 0, 0))
      this.dust(p, phase, 1.18 * scale, color, c.natural ? 0.9 : 0.36)
      if(recalled && c.pull) {
        const a=this.game.actors[c.pull.id]
        const range=Math.max(.01,Math.hypot(p.x-a.x,p.z-a.z))
        for(let i=0;i<8;i++){
          const t=i*.089
          const size=(.158-i*.014)*scale
          this.glints.add({
            x:p.x+(p.x-a.x)*t/range, y:p.y+.049*Math.cos(phase+i*.69),
            z:p.z+(p.z-a.z)*t/range,
          },size,size,.1,i%3?0x7be8ff:0xffdf8a)
        }
      }
    }
    for (const o of this.game.orbs) {
      const i = POWER_KINDS.indexOf(o.kind)
      const p = orbPose(o, t)
      // The glass shader computes opacity separately. Use the spare channel for the glyph index.
      this.orbs.slot = this.probe(o) + i
      this.orbs.add(p, 1, 1, 1, colors[i])
      this.dust(p, p.phase, 1.98, colors[i], 1.25)
    }
    this.orbs.mat.setFloat('seconds', t)
    this.gems.flush()
    this.orbs.flush()
    this.glints.flush()
  }
}
