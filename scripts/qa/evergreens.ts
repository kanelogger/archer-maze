// Offline atlas generator. Run with bun scripts/qa/evergreens.ts from the
// project root, with ffmpeg and cwebp installed. No external image input.
import { execFileSync } from 'node:child_process'
import { clamp, rng } from '../../src/core/math'

// Sixteen different spruce crowns. Each atlas cell is 128 x 256. The
// channels hold the azimuth of the nearest bough, its local shade, the
// fraction of young shoots and their coverage. No sky colour is baked in.
const atlasWidth = 1024,
  atlasHeight = 512
const width = 128,
  height = 256
const turn = Math.PI * 2
function spruceAtlas() {
  const data = new Uint8Array(atlasWidth * atlasHeight * 4)
  const random = rng(0x103a7b)
  const depth = new Float32Array(width * height)
  for (let tree = 0; tree < 16; tree++) {
    const start = (tree % 8) * width + (tree >> 3) * height * atlasWidth
    const old = tree % 4 === 2,
      spruce = tree % 4 < 2
    const lower = old ? 49 + 38 * random() : 19 + 36 * random()
    const form = 0.54 + 0.53 * random()
    const twist = random() * turn
    depth.fill(-100)
    // Stamp a short spray into the current 3D branch layer. Projecting
    // each tuft separately keeps the gaps between the lowest dead limbs.
    function spray(cx: number, cy: number, z: number, r: number, bearing: number, light: number, tip: number) {
      const minX = Math.max(2, Math.floor(cx - r)),
        minY = Math.max(2, Math.floor(cy - r))
      const maxX = Math.min(width - 3, Math.ceil(cx + r)),
        maxY = Math.min(height - 3, Math.ceil(cy + r))
      const edge = (r + 0.41) ** 2
      for (let y = minY; y <= maxY; y++) {
        const row = (y - cy) ** 2
        for (let x = minX; x <= maxX; x++) {
          const d = row + (x - cx) ** 2
          if (d >= edge) continue
          const j = y * width + x,
            k = (start + (height - 1 - y) * atlasWidth + x) * 4
          const coverage = Math.min(1, (edge - d) / (2 * r))
          const a = data[k + 3] / 255
          if (z > depth[j]) {
            data[k] = 17 * Math.round(7.5 * (1 + bearing))
            data[k + 1] = 17 * Math.round(15 * clamp(light, 0, 1))
            data[k + 2] = 17 * Math.round(15 * tip)
            depth[j] = z
          }
          data[k + 3] = Math.round((a + (1 - a) * coverage) * 255)
        }
      }
    }
    const stem = (h: number) => 64 + 1.35 * Math.sin(h * 0.042 + twist) + 0.67 * Math.sin(0.081 * h)
    for (let h = 3; h < height - 3; h++) spray(stem(h), h, 0, 2.94 - 0.009 * h, 0, 0.18, 0.03)
    const whorls = 17 + Math.floor(9 * random())
    for (let i = 0; i < whorls; i++) {
      const t = i / whorls
      const branches = 4 + Math.floor(random() * 3)
      const phase = twist + i * 2.39 + random() * 0.64
      const radius = 54 * (1 - t) ** form * (0.75 + 0.31 * random())
      for (let j = 0; j < branches; j++) {
        if (random() < (old ? 0.21 : 0.08)) continue
        const h = lower + t * (248 - lower) + 6 * random()
        const x0 = stem(h)
        const angle = phase + (j * turn) / branches + 0.41 * random()
        const along = Math.cos(angle),
          toward = Math.sin(angle)
        const length = radius * (0.71 + 0.39 * random())
        const sag = (0.13 + 0.39 * random()) * (spruce ? 0.89 : 1 - t)
        const tilt = (spruce ? 0.14 : 0.47) * t - sag
        const tint = 0.12 + 0.47 * t + random() * 0.22
        const count = 2 + Math.ceil(length * 0.68)
        const loss = old && t < 0.4 && random() < 0.43
        for (let s = 0; s <= count; s++) {
          const u = s / count
          const distance = u * length
          const cx = x0 + distance * along + 1.46 * Math.sin(u * 5 + angle)
          const cy = h + distance * (tilt + 0.24 * u * u) + 1.73 * Math.sin(u * 4 + phase)
          const z = distance * toward
          const radial = (1 - u) * (1 - t)
          spray(cx, cy, z, 0.69 + radial, along, tint * 0.72, 0.1)
          if (loss) continue
          // Laterals follow gravity first, then curve up into the light.
          const reach = (2.9 + radial * 11.4) * (0.6 + random() * 0.57)
          const side = s % 2 ? 1 : -1
          const dx = 0.31 * along - 0.69 * toward * side
          const dz = 0.31 * toward + 0.69 * along * side
          const fall = (spruce ? 0.63 : 0.08) + random() * 0.81 - t * 0.55
          for (let k = 0; k < reach; k += 1.3) {
            const tip = k / reach
            const w = (1.36 + radial * 1.75) * (1.02 - 0.67 * tip)
            spray(
              cx + k * dx + random() - 0.5,
              cy + k * (0.36 * tip - fall) + random(),
              z + k * dz,
              w,
              0.74 * along + 0.26 * dx,
              tint + 0.18 * u + 0.12 * tip,
              tip,
            )
          }
        }
      }
    }
    // The apical bud and the fine shoots that replace storm damage.
    for (let i = 0; i < 28; i++) {
      const h = 231 + 19 * random()
      const side = random() * 2 - 1
      spray(stem(h) + side * (252 - h) * 0.33, h, 1, 0.68 + random(), side, 0.8, 0.93)
    }
  }
  return data
}

const image = execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    atlasWidth + 'x' + atlasHeight,
    '-i',
    'pipe:0',
    '-frames:v',
    '1',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    'pipe:1',
  ],
  { input: spruceAtlas(), maxBuffer: 4 * 1024 * 1024 },
)
execFileSync('cwebp', ['-quiet', '-lossless', '-m', '6', '-o', 'public/art/spruce.webp', '--', '-'], { input: image })
