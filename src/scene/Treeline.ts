import { meterFor } from './LightMeter'
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData'
import type { Scene } from '@babylonjs/core/scene'
import { CELL, SIZE } from '../config/balance'
import { rng } from '../core/math'
import { lightning, weatherAt, windAt } from '../core/Weather'
import { media } from '../media'
import { lunarShadow, spectrum } from './Eclipse'
import { moonDirection } from './Sky'

const center = (SIZE * CELL) / 2
const turn = 2 * Math.PI
const belts = [
  { count: 268, radius: 80, base: -0.7, rise: 2.31, growth: 6.73 },
  { count: 389, radius: 108, base: 3.54, rise: 3.02, growth: 7.95 },
  { count: 576, radius: 145, base: 7.66, rise: 4.28, growth: 9.42 },
]
const levels = [0, 0.24, 0.54, 0.79, 1]
const widths = [0.96, 1, 0.97, 0.74, 0.39]
const columns = 5
const shelf = [-34, -9, -2.9, 0, 3.5]
const slopes = shelf.length

// Three ridges fixed in world space. Each crown is folded around its
// own leader, with taper, wind lean and a different aspect on the slope.
// The two sides are visible as the camera turns. No camera-facing cards.
export function pineRidges() {
  const random = rng(0x912ea3)
  const count = belts.reduce((sum, b) => sum + b.count, 0)
  const vertices = count * columns * levels.length + (count + belts.length) * slopes
  const quads = count * ((columns - 1) * (levels.length - 1) + slopes - 1)
  if (vertices > 65535) throw new Error('Treeline exceeds 16-bit vertex range')
  const positions = new Float32Array(vertices * 3)
  const shades = new Float32Array(vertices)
  const crowns = new Float32Array(vertices * 4)
  const indices = new Uint16Array(quads * 6)
  let cursor = 0,
    next = 0
  const vertex = (
    x: number,
    y: number,
    z: number,
    shade: number,
    u: number,
    v: number,
    side: number,
    tip: number,
  ) => {
    const id = cursor++
    positions[id * 3] = x
    positions[id * 3 + 1] = y
    positions[id * 3 + 2] = z
    shades[id] = shade
    crowns[4 * id] = u
    crowns[4 * id + 1] = v
    crowns[4 * id + 2] = side
    crowns[4 * id + 3] = tip
    return id
  }
  const quad = (i: number, stride: number) => {
    indices[next++] = i - 1 - stride
    indices[next++] = i - stride
    indices[next++] = i - 1
    indices[next++] = i - 1
    indices[next++] = i - stride
    indices[next++] = i
  }
  for (const [layer, belt] of belts.entries()) {
    const { count, radius, base, rise, growth } = belt
    const rock = (a: number) => {
      const p = a + layer * 1.34
      return (
        base +
        rise *
          (0.88 * Math.sin(4 * p) +
            0.56 * Math.cos(7 * p + 0.73) +
            0.32 * Math.sin(14 * p) +
            0.17 * Math.cos(31 * p) +
            0.078 * Math.sin(59 * p) +
            0.043 * Math.cos(113 * p))
      )
    }
    for (let j = 0; j <= count; j++) {
      const a = (turn * j) / count
      // Vary the local fall as well as the contour. Tie both ends of
      // each loop together, including the light, at the azimuth seam.
      for (let k = 0; k < slopes; k++) {
        const f = Math.min(1, k / (slopes - 2))
        const r = radius - 5.39 * (1 - f) * (1 + 0.69 * Math.cos(11 * a + layer))
        const height = rock(a) + shelf[k]
        const light = f * (0.25 + 0.12 * Math.sin(8 * a) + 0.07 * Math.sin(29 * a))
        const thicket = (j / count) * Math.round((turn * radius) / 2.65)
        const id = vertex(center + r * Math.sin(a), height, center + r * Math.cos(a), light, thicket, shelf[k], 0, -1)
        if (j && k) quad(id, slopes)
      }
    }
    for (let j = 0; j < count; j++) {
      // Uneven angular spacing gives little copses and clearings, not
      // a uniform row of alternating tall and short pines.
      const t = (turn * (j + random())) / count
      const a = t + 0.029 * Math.sin(17 * t + layer) + 0.017 * Math.cos(31 * t - 0.73 * layer)
      const r = radius + (random() - 0.53) * 8.4
      const x = center + Math.sin(a) * r,
        z = center + Math.cos(a) * r
      const size = 0.77 + 0.29 * Math.cos(8 * a + layer) ** 2
      const height = growth * size * (0.59 + 0.88 * random() ** 1.5)
      const y = rock(a) - 0.57 - 0.18 * Math.max(0, radius - r)
      const width = height * (0.377 + 0.317 * random())
      const shade = 0.33 + random() * 0.58
      const lean = height * (random() - 0.48) * 0.153
      const bend = (random() - 0.5) * 0.057 * height
      const yaw = a + 0.43 * (random() - 0.5)
      const axisX = Math.sin(yaw),
        axisZ = Math.cos(yaw)
      const flip = random() > 0.5 ? 1 : -1
      const species = Math.floor(random() * 16)
      for (let k = 0; k < levels.length; k++) {
        const h = levels[k]
        const spine = lean * h + bend * Math.sin(h * Math.PI)
        for (let i = 0; i < columns; i++) {
          const u = (i / (columns - 1) - 0.5) * widths[k]
          const cross = u * width + spine
          const depth = width * (0.35 - u * u) * (0.67 - 0.53 * h)
          const id = vertex(
            x + axisZ * cross - axisX * depth,
            y + h * height,
            z - axisX * cross - axisZ * depth,
            shade,
            ((species % 8) + 0.5 + flip * u) / 8,
            (Math.floor(species / 8) + h) / 2,
            u,
            h,
          )
          if (i && k) quad(id, columns)
        }
      }
    }
  }
  return { positions, shades, crowns, indices }
}

export function createTreeline(scene: Scene, yaw = 0, clock?: () => number) {
  const { positions, shades, crowns, indices } = pineRidges()
  const mesh = new Mesh('pine ridges', scene)
  const data = new VertexData()
  data.positions = positions
  data.indices = indices
  data.applyToMesh(mesh)
  mesh.setVerticesData('shade', shades, false, 1)
  mesh.setVerticesData('crown', crowns, false, 4)
  mesh.isPickable = false
  mesh.applyFog = false
  mesh.freezeWorldMatrix()
  const material = new ShaderMaterial(
    'alpine mist',
    scene,
    {
      vertexSource: `
      precision highp float;
      attribute vec3 position;
      attribute float shade;
      attribute vec4 crown;
      uniform mat4 viewProjection;
      uniform vec3 cameraPosition, haze, moon;
      uniform vec4 weather, wind;
      ${spectrum}
      varying vec4 sprig;
      varying vec3 color, sun;
      void main(){
        vec3 p = position;
        float top = max(0.,crown.w);
        if(top>0.){
          float sway=.56+.32*sin(.36*p.x+.51*p.z+weather.w*1.36);
          p.xz+=wind.xy*sway*top*top*.084;
        }
        vec3 d=p-cameraPosition;
        float path=length(d);
        vec3 ray=d/max(.001,path);
        float facing=max(0.,dot(ray,moon));
        float silver=pow(facing,13.)*weather.x;
        float flash=weather.z*(.16+.84*pow(max(0.,dot(ray.xz,wind.zw)),6.));
        float low=exp2(-.23*max(0.,p.y-1.));
        float trans=exp2(-path*(.0106+.0038*weather.y+.0018*low));
        // This distant pass works in display values. Take the same
        // approximate square-root transfer as the sky panorama.
        vec3 fill=sqrt(skySpectrum()), key=sqrt(moonSpectrum());
        vec3 pine=(vec3(.014,.037,.058)+vec3(.045,.073,.084)*shade*(.67+.46*top))*fill;
        vec3 valley=haze*((.89+.20*low+.27*smoothstep(67.,169.,path))*fill+.39*silver*key);
        valley+=flash*vec3(.103,.145,.208);
        color=mix(valley,pine,trans);
        float crownLight=.56+.44*shade;
        sun=key*((.55+.78*silver)*weather.x*trans*crownLight*crownLight);
        sprig=crown;
        gl_Position=viewProjection*vec4(p,1.);
      }`,
      fragmentSource: `
      precision highp float;
uniform vec2 exposureGain;
      varying vec4 sprig;
      varying vec3 color, sun;
      uniform sampler2D needles;
      // Short firs between the tall crowns. The vertical coordinate is
      // relative to the local hill. No lateral sliding during a turn.
      float sapling(float x,float y,float mip){
        float n=floor(x);
        float tile=floor(16.*fract(n*.61803399));
        float v=y*(.28+.14*fract(n*.7531))+.114;
        vec2 uv=vec2(mod(tile,8.)+fract(x),floor(tile/8.)+clamp(v,0.,1.));
        return textureLod(needles,uv/vec2(8.,2.),mip).a*(1.-smoothstep(.85,1.,v));
      }
      void main(){
        vec3 light=color;
        if(sprig.w>=0.){
          vec4 tuft=texture2D(needles,sprig.xy);
          if(tuft.a<.39)discard;
          vec3 spray=tuft.rgb/max(.51,tuft.a);
          float side=(spray.x-.5)*sprig.z;
          float edge=smoothstep(.51,.98,spray.y+.42*spray.z+.12*side);
          light+=vec3(.056,.101,.148)*sun*edge;
          light*=.94+.16*spray.y;
        }else{
          float mip=clamp(log2(max(1.,128.*fwidth(sprig.x))),0.,3.4);
          float h=sprig.y;
          float crown=sapling(sprig.x,h,mip);
          float brush=sapling(sprig.x*2.+.37,h*.92+.51,mip);
          if(h>0. && max(crown,brush)<.34)discard;
          // Behind the edge, smaller trunks dissolve into a mottled
          // slope. Interleaved spruce tips keep it off the skyline.
          float lower=sapling(sprig.x*1.3+.8,mod(h+6.,2.5),mip);
          light*=.93+.14*crown+.08*brush+.09*lower;
        }
        gl_FragColor=vec4(light*exposureGain.y,1.);
      }`,
    },
    {
      attributes: ['position', 'shade', 'crown'],
      uniforms: ['viewProjection', 'cameraPosition', 'haze', 'moon', 'weather', 'wind'],
      samplers: ['needles'],
    },
  )
  material.setTexture(
    'needles',
    new Texture(media('/art/spruce.webp'), scene, false, true, Texture.TRILINEAR_SAMPLINGMODE),
  )
  material.setColor3('haze', scene.fogColor)
  material.setVector4('lunarShadow', lunarShadow(scene))
  material.setVector2('exposureGain',meterFor(scene).gain)
  material.setVector3('moon', moonDirection(yaw))
  const phase = [1, 0, 0, 0],
    breeze = [0, 0, 0, 1]
  material.setArray4('weather', phase)
  material.setArray4('wind', breeze)
  if (clock)
    scene.onBeforeRenderObservable.add(() => {
      const time = clock()
      const sky = weatherAt(time),
        wind = windAt(time)
      const strike = sky.flash > 0 ? lightning.find((b) => b.time <= time && time < b.time + 1.4) : undefined
      phase[0] = sky.moon
      phase[1] = sky.rain
      phase[2] = sky.flash
      phase[3] = time
      breeze[0] = wind.x
      breeze[1] = wind.z
      breeze[2] = Math.sin(strike?.yaw ?? 0)
      breeze[3] = Math.cos(strike?.yaw ?? 0)
    })
  material.backFaceCulling = false
  mesh.material = material
}
