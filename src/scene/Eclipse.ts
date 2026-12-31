import { Vector4 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { clamp } from '../core/math'

// Distances in lunar radii. The transit is compressed into the last part
// of the match. Only light changes, never aim, visibility tests or damage.
export const shadowRadius = 2.58
export const midEclipse = 251
const secondsPerRadius = 12.4
const offset = .84
const tilt = -.38

/** Intersection area of the lunar disc and the Earth's projected umbra,
 * divided by the area of the full disc. The same area drives direct light
 * and the sky. Partial phases take longer than the passage of a point. */
export function obscured(d:number) {
  const r=shadowRadius
  if (d>=r+1) return 0
  if (d<=r-1) return 1
  const x=(d*d + 1 - r*r)/(2*d)
  const a=Math.acos(clamp(x,-1,1))
  const b=Math.acos(clamp((d-x)/r,-1,1))
  return clamp((a+r*r*b-d*Math.sqrt(Math.max(0,1-x*x)))/Math.PI,0,1)
}

export function eclipseAt(time:number, out=new Vector4()) {
  const along = (time-midEclipse)/secondsPerRadius
  const x = along*Math.cos(tilt)-offset*Math.sin(tilt)
  const y = along*Math.sin(tilt)+offset*Math.cos(tilt)
  const distance = Math.hypot(x,y)
  const cover = obscured(distance)
  // Softer occultation begins outside the geometric edge. A small
  // exposure adaptation preserves the dark materials during totality.
  const penumbra=clamp((shadowRadius+1.42-distance)/.42,0,1)
  return out.set(x,y,cover,penumbra*penumbra*(3-2*penumbra))
}

const phases = new WeakMap<Scene,Vector4>()
export function lunarShadow(scene:Scene) {
  let v=phases.get(scene)
  if(!v)phases.set(scene,v=eclipseAt(0))
  return v
}

export const spectrum = `
#ifndef LUNAR_SPECTRUM
#define LUNAR_SPECTRUM
uniform vec4 lunarShadow;
vec3 moonSpectrum() {
  // Keep a warm, playable residual key during totality.
  return mix(vec3(1.),vec3(.96,.337,.139),lunarShadow.z);
}
vec3 skySpectrum(){
  return mix(vec3(1.),vec3(1.29,.898,.818),lunarShadow.z);
}
#endif
`

// Apply the moving shadow to the surveyed surface before either cloud
// layer is composed. No second moon, lens flare or screen-space mask.
export const eclipseDisc = `
vec3 lunarRadiance(vec2 uv,vec2 centre,vec3 sky) {
  if(lunarShadow.w<.0001)return sky;
  vec2 projected=(uv-centre)*vec2(2172./61.6,724./59.);
  float r=length(projected);
  float scatter=exp2(-.053*r*r)*lunarShadow.z;
  vec3 vault=sky*mix(vec3(1.),vec3(1.17,.67,.52),scatter)*mix(vec3(1.),vec3(1.073,.921,.907),lunarShadow.z);
  if(r>1.084)return vault;
  float band=length(projected-lunarShadow.xy)-${shadowRadius};
  float shadow=1.-smoothstep(-.205,.228,band);
  float dark=smoothstep(.05,1.64,-band);
  float silver=exp2(-.97*band*band*51.);
  float fade=1.-smoothstep(.975,1.028,r);
  float soil=dot(sky,vec3(.32,.51,.17));
  vec3 copper=mix(vec3(1.12,.592,.242),vec3(.69,.198,.088),dark);
  vec3 ember=copper*pow(max(.0001,soil),1.62)+silver*vec3(.17,.165,.14);
  return mix(vault,mix(sky,ember,shadow*lunarShadow.w),fade);
}
`
