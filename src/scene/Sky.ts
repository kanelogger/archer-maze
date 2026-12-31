import { meterFor } from './LightMeter'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import type { Scene } from '@babylonjs/core/scene'
import { media } from '../media'
import { lightning, weatherAt } from '../core/Weather'
import { highCloud } from './Discharge'
import reflectedSky from './glsl/reflection.glsl?raw'
import { eclipseAt, eclipseDisc, lunarShadow, spectrum } from './Eclipse'

const radians = Math.PI / 180
const elevation = 17 * radians
const bearing = -17 * radians

// Surveyed in horizon.webp. The front of the dome gets more texels per degree
// so both the moon and the castle fit a normal over-the-shoulder field of view.
const moonU = 992 / 2172
const moonV = 405 / 724
const frontScale = 2.64
const skySlice = .56
export const skyFrame = [moonU, moonV, frontScale, elevation] as const

export function moonDirection(yaw: number) {
  return new Vector3(
    Math.sin(yaw + bearing) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(yaw + bearing) * Math.cos(elevation),
  )
}

export function castleBearing(yaw: number) {
  const spireU = 1405 / 2172
  return yaw + bearing + ((spireU - moonU) * 2 * Math.PI) / frontScale
}

// Keep the original landmark composition. The tighter central part of
// the sky survey is shared with the reflected directions in brass, glass,
// and water. The remapping vanishes before reaching the skyline.
const lunarDisc = `
vec2 lunarUV(vec2 uv, vec2 centre) {
  vec2 delta=uv-centre;
  float r=length(delta*vec2(1.,.3333333));
  // The original disk ends at r=.0284. Contract the sampling annulus
  // before the first horizontal cloud band. Do not distort mountain
  // contours or drag the cloud field towards the moon.
  float sampleR=r<.0165 ? r*1.78 : mix(.02937,.0355,clamp((r-.0165)/.019,0.,1.));
  return r>=.0355 ? uv : centre+delta*(sampleR/max(r,.000001));
}
`
export const reflection = spectrum + lunarDisc + eclipseDisc + reflectedSky
const vertexSource = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 worldViewProjection;
uniform float horizonV;
varying vec4 panoramaUV;
varying float rearMix;
varying vec3 skyRay;

void main() {
  // Two fixed angular resolutions. V never varies with heading, keeping
  // straight ridgelines and cloud bands free from lateral shearing.
  const float front = ${frontScale};
  const float back = 1.43;
  float angle = abs(uv.x - 0.5);
  float latitude = 0.25 - uv.y * ${skySlice * .5};
  float rear = uv.x > 0.5 ? uv.x - 1.0 : uv.x;
  panoramaUV = vec4(0.5 + (uv.x - 0.5) * front, horizonV - latitude * 3.0 * front,
                    0.5 + rear * back, 0.839 - latitude * 4.94);
  rearMix = smoothstep(0.16, 0.186, angle);
  skyRay = (world * vec4(position, 0.0)).xyz;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}
`

const fragmentSource = `
precision highp float;
uniform sampler2D panorama;
uniform vec3 cameraPosition;
uniform vec2 exposureGain;
uniform vec3 moon;
uniform vec3 haze;
uniform float elapsed;
uniform vec4 weather; // rain, direct lunar transmission, discharge, bearing
varying vec4 panoramaUV;
varying float rearMix;
varying vec3 skyRay;
${spectrum}
${lunarDisc}
${eclipseDisc}
float randomCell(vec2 p) {
  vec3 v = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  v += dot(v, v.yzx + 33.33);
  return fract((v.x + v.y) * v.z);
}

float vapor(vec2 p) {
  vec2 a = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(randomCell(a), randomCell(a + vec2(1,0)), f.x),
             mix(randomCell(a + vec2(0,1)), randomCell(a + vec2(1,1)), f.x), f.y);
}

void main() {
  vec3 ray = normalize(skyRay);
  vec2 lunar=lunarUV(panoramaUV.xy,vec2(${moonU},${moonV}));
  vec3 color = lunarRadiance(lunar,vec2(${moonU},${moonV}),texture2D(panorama, lunar).rgb);
  // Use only unlit mountain ranges on the opposite side. Crossfade the
  // alpine valley over the area containing the moon and castle, so both
  // landmarks appear once. The rear's central longitude is UV-continuous.
  vec2 back = panoramaUV.zw;
  float valley = smoothstep(0.343, 0.402, back.x) * (1.0 - smoothstep(0.706, 0.769, back.x));
  vec2 ridge = vec2(0.359 - (back.x - 0.343) * 0.82, back.y - 0.034);
  vec3 farSide = mix(texture2D(panorama, back).rgb, texture2D(panorama, ridge).rgb, valley);
  color = mix(color, farSide * vec3(0.73, 0.81, 0.90)*sqrt(skySpectrum()), rearMix);
  float v = mix(panoramaUV.y, back.y, rearMix);
  float sky = smoothstep(0.0, 0.135, v) * (1.0 - smoothstep(0.84, 0.98, ray.y));
  color = mix(vec3(0.011, 0.031, 0.071), color, sky);

  // A second layer of thin cirrus moves through world space at 320 m.
  // Intersect the ray with that plane instead of scrolling the mountains.
  vec2 field = cameraPosition.xz + ray.xz * ((320.0 - cameraPosition.y) / max(0.1, ray.y));
  vec2 p = (field - vec2(5.0, 1.8) * elapsed) * vec2(0.005, 0.008);
  float density = 0.56 * vapor(p) + 0.29 * vapor(p * 2.5) + 0.15 * vapor(p * 6.5);
  float veil = smoothstep(0.40, 0.82, density) * smoothstep(0.11, 0.34, ray.y);
  float silver = exp2(-25.0 * (1.0 - dot(ray, moon)));
  vec3 corona=mix(vec3(1.),vec3(1.16,.55,.33),lunarShadow.z);
  color = mix(color, vec3(0.24, 0.36, 0.53)*sqrt(skySpectrum()) + silver * 0.34*corona, veil * 0.17);
  // Streaks of high cloud partly veil the bright lunar limb. Project onto
  // the same layer so the wisps remain still when the player pans.
  if (silver > .08) {
    vec2 wisps = vec2(p.x-.37*p.y, .42*p.x+p.y)*vec2(2.4,9.4);
    float strand = vapor(wisps+vec2(1.82*density,3.16*density));
    float depth = smoothstep(.48,.82,.36*density+.64*strand);
    float veilLight = smoothstep(.08,.95,silver)*depth;
    vec3 scatter = mix(vec3(.19,.27,.39),vec3(.58,.72,.91)*corona,silver*silver);
    color = mix(color, scatter, veilLight*.56*smoothstep(.14,.25,ray.y));
  }

  // A lower, faster drifting shelf of ragged cloud. Its edge moves
  // independently of the high cirrus, leaving occasional shafts of light.
  float bank = smoothstep(.091,.255,ray.y);
  float rain = weather.x;
  vec2 lower = field * vec2(.0028,.0049) - elapsed * vec2(.032,-.004);
  float cell = vapor(lower + .56 * density);
  float layer = .56 * cell + .29 * vapor(2.58 * lower + vec2(density,cell))
             + .15 * vapor(6.71 * lower + vec2(cell,density));
  float storm = bank * smoothstep(.61-rain*.34,.84-rain*.27,layer);
  vec3 base = vec3(.056,.105,.184) + vec3(.19,.21,.25) * (1. - layer);
  vec3 rim = vec3(.37,.49,.62) * corona * silver * (1.-.72*layer);
  color = mix(color * (.83+.17*weather.y), base+rim, storm * (.20+.68*rain));
  if (weather.z > .0) {
    vec2 toward = vec2(sin(weather.w),cos(weather.w));
    float facing = max(0.,.936*dot(ray.xz,toward)+ray.y*.34);
    float pulse = weather.z * (.16+.84*bank) * (.16+pow(facing,12.));
    color += pulse*vec3(.48,.57,.83)*(.29+.52*layer+.55*storm);
  }
  // Blue scattered light is least saturated around the sunlit edge
  // of the moon. Let the surrounding volume pick up the same cloud veil.
  float silverLight=exp2(-67.*(1.-dot(ray,moon)));
  color+=vec3(.054,.063,.069)*corona*silverLight*(1.-.68*storm);
  color=mix(color,vec3(dot(color,vec3(.22,.67,.11))),.09+.08*rain);
  // Long paths close to the horizon converge on the maze's fog color.
  float air = exp2(-24.0 * max(0.0, ray.y));
  gl_FragColor = vec4(mix(color, haze, 0.82 * air)*exposureGain.y, 1.0);
}
`

export function createSky(scene: Scene, yaw = 0, clock?: () => number) {
  const sky = new ShaderMaterial(
    'moonlit horizon',
    scene,
    { vertexSource, fragmentSource },
    {
      attributes: ['position', 'uv'],
      uniforms: ['world', 'worldViewProjection', 'horizonV', 'cameraPosition', 'elapsed', 'moon', 'haze', 'weather'],
      samplers: ['panorama'],
    },
  )
  const image = new Texture(media('/art/horizon.webp'), scene, false, false, Texture.TRILINEAR_SAMPLINGMODE)
  image.wrapU = image.wrapV = Texture.CLAMP_ADDRESSMODE
  const phase=lunarShadow(scene)
  sky.setVector4('lunarShadow',phase)
  sky.setVector2('exposureGain',meterFor(scene).gain)
  sky.setTexture('panorama', image)
  sky.setVector3('moon', moonDirection(yaw))
  sky.setColor3('haze', scene.fogColor)
  sky.setFloat('horizonV', moonV + (elevation * 3 * frontScale) / (2 * Math.PI))
  sky.disableDepthWrite = true
  sky.fogEnabled = false

  const dome = CreateSphere(
    'sky',
    { diameter: 300, slice: skySlice, sideOrientation: Mesh.BACKSIDE, segments: 80 },
    scene,
  )
  dome.material = sky
  // Babylon sphere U=0.75 points along +Z. Only the camera translation
  // follows the player. Turning never rotates the mountains or the light.
  dome.rotation.y = yaw + bearing + (0.25 - (moonU - 0.5) / frontScale) * 2 * Math.PI
  dome.infiniteDistance = true
  dome.applyFog = false
  dome.isPickable = false
  let elapsed = 0
  if (clock) highCloud(scene,clock)
  scene.onBeforeRenderObservable.add(() => {
    elapsed = clock ? clock() : elapsed + Math.min(scene.getEngine().getDeltaTime(), 80) * 0.001
    eclipseAt(elapsed,phase)
    const air = weatherAt(elapsed)
    const bolt = lightning.find(b => b.time <= elapsed && elapsed < b.time + 1.4)
    sky.setArray4('weather', [air.rain, air.moon, air.flash, bolt?.yaw ?? 0])
    sky.setFloat('elapsed', elapsed)
  })
  return image
}
