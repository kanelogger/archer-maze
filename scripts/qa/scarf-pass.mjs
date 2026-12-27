// node scripts/qa/scarf-pass.mjs path/to/traverse.mp4 > report.json
// The same camera path, purple scarf and unobstructed canvas are required.
// These measurements locate frames to inspect. A folded or split tail can
// also span two purple bands, so the counts alone are not a pass/fail test.
import { spawnSync } from 'node:child_process'
import { basename, resolve } from 'node:path'

const start = 6.4,
  end = 7.1
const crop = { x: 560, y: 150, width: 640, height: 310 }
const stripe = [715, 990]
const bytes = crop.width * crop.height * 3

function decode(file) {
  // showinfo precedes selection so its frame index is the original decoded
  // frame number. Use presentation timestamps, including variable-rate WebM,
  // and never duplicate, drop or interpolate frames to force a nominal FPS.
  const filter = [
    'showinfo=checksum=0',
    `select='between(t,${start},${end})'`,
    'scale=1280:720:flags=lanczos',
    'format=yuv420p',
    `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`,
  ].join(',')
  const run = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostats',
      '-nostdin',
      '-xerror',
      '-i',
      resolve(file),
      '-map',
      '0:v:0',
      '-vf',
      filter,
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 128 * 1024 * 1024 },
  )
  if (run.error) throw run.error
  const log = run.stderr.toString()
  if (run.status !== 0) throw Error(log.slice(-1000))
  const base = log.match(/config in time_base:\s*(\d+)\/(\d+)/)
  if (!base) throw Error('Missing video time base')
  const stamps = []
  let size
  for (const row of log.matchAll(
    /showinfo[^\n]*?\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:[^\n]*?\bs:(\d+x\d+)/g,
  )) {
    const time = (Number(row[2]) * Number(base[1])) / Number(base[2])
    if (time < start || time > end) continue
    size ??= row[3]
    if (row[3] !== size || !['1280x720', '1920x1080'].includes(size))
      throw Error('Expected 720p or 1080p video')
    const frame = Number(row[1])
    if (stamps.length && frame !== stamps.at(-1).frame + 1) throw Error('Missing adjacent source frame')
    stamps.push({ frame, seconds: Number(time.toFixed(6)) })
  }
  if (stamps.length < 3 || run.stdout.length !== stamps.length * bytes) {
    throw Error(
      `Window contained ${stamps.length} timestamps and ${run.stdout.length / bytes} decoded frames`,
    )
  }
  return { size, stamps, pixels: run.stdout }
}

function measure(pixels) {
  let purple = 0,
    splitColumns = 0,
    centreSplits = 0
  for (let x = 0; x < crop.width; x++) {
    let last = -1,
      count = 0,
      split = false
    for (let y = 0, i = x * 3; y < crop.height; y++, i += crop.width * 3) {
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2]
      if (b - r <= 31 || b - g <= 51 || r - g <= 9 || r <= 64) continue
      if (last >= 0 && y - last >= 10) split = true
      count++
      last = y
    }
    purple += count
    if (count <= 20 || !split) continue
    splitColumns++
    if (crop.x + x >= stripe[0] && crop.x + x <= stripe[1]) centreSplits++
  }
  return { purple, splitColumns, centreSplits }
}

function report(file) {
  const { size, stamps, pixels } = decode(file)
  const frames = []
  for (const [i, stamp] of stamps.entries()) {
    const sample = measure(pixels.subarray(i * bytes, (i + 1) * bytes))
    const previous = frames.at(-1)
    frames.push({
      ...stamp,
      ...sample,
      areaChange: previous ? sample.purple - previous.purple : null,
      splitChange: previous ? sample.centreSplits - previous.centreSplits : null,
    })
  }
  const peak = (metric, sign = 1) =>
    frames
      .filter((row) => row[metric] !== null)
      .reduce((a, b) => (sign * b[metric] > sign * a[metric] ? b : a))
  return {
    source: basename(file),
    inputSize: size,
    analysisSize: '1280x720',
    seconds: [start, end],
    crop,
    centreColumnsInclusive: stripe,
    rule: 'RGB24: B-R > 31, B-G > 51, R-G > 9, R > 64. Split: >20 purple pixels and adjacent purple Y coordinates at least 10 px apart.',
    count: frames.length,
    intervals: frames.length - 1,
    maxAreaDrop: peak('areaChange', -1),
    maxAreaRise: peak('areaChange'),
    maxCentreSplits: peak('centreSplits'),
    maxSplitRise: peak('splitChange'),
    frames,
  }
}

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/qa/scarf-pass.mjs path/to/traverse.mp4')
  process.exitCode = 1
} else {
  console.log(JSON.stringify(report(process.argv[2]), null, 2))
}
