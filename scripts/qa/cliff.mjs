// Build the distant crag survey from Amal Kumar's CC0 Marble Cliff 02.
// https://polyhaven.com/a/marble_cliff_02 and https://polyhaven.com/license
// node scripts/qa/cliff.mjs <directory with the official 1K JPEG maps>
// Requires ffmpeg and cwebp only for this offline conversion.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const root = process.argv[2]
if (!root) throw Error('Expected the Marble Cliff 02 JPEG directory')
const size = 512
const dimension = size + 'x' + size
const load = (suffix, rgb = false) =>
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      join(root, 'marble_cliff_02_' + suffix + '_1k.jpg'),
      '-vf',
      'scale=' + size + ':' + size + ':flags=lanczos',
      '-pix_fmt',
      rgb ? 'rgb24' : 'gray',
      '-f',
      'rawvideo',
      '-frames:v',
      '1',
      'pipe:1',
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  )

const diffuse = load('diff'),
  normals = load('nor_gl', true),
  height = load('disp'),
  ao = load('ao')
const packed = Buffer.alloc(size * size * 4)
for (let i = 0; i < diffuse.length; i++) {
  // XY normal, diffuse value including cavity shade, and full-range
  // height with a reserved floor to preserve RGB in a premultiplied mip.
  packed[4 * i] = normals[3 * i]
  packed[4 * i + 1] = normals[3 * i + 1]
  packed[4 * i + 2] = Math.round(diffuse[i] * (0.29 + (0.71 * ao[i]) / 255))
  packed[4 * i + 3] = Math.round(51 + 0.8 * height[i])
}
const png = execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    dimension,
    '-i',
    'pipe:0',
    '-f',
    'image2pipe',
    '-frames:v',
    '1',
    '-vcodec',
    'png',
    'pipe:1',
  ],
  { input: packed, maxBuffer: 4 * 1024 * 1024 },
)
execFileSync(
  'cwebp',
  ['-quiet', '-q', '92', '-sharp_yuv', '-alpha_q', '69', '-m', '6', '-o', 'public/art/cliff.webp', '--', '-'],
  { input: png },
)
