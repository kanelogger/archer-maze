import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { clamp } from '../core/math'
import type { Actor } from '../core/types'

/** The wrist follows a sudden turn with a short, damped lag. Integrate the
 * impulse from changes in pose, so a duplicate display frame or a paused
 * clock cannot pump the spring. These offsets are in view-model metres. */
export class HandInertia {
  x = 0
  y = 0
  z = 0
  private dx = 0
  private dy = 0
  private dz = 0
  private last = -1
  private yaw = 0
  private pitch = 0
  private vx = 0
  private vy = 0
  private vz = 0

  sample(a: Actor, time: number) {
    const dt = time - this.last
    if (dt === 0 && a.hp) return
    if (!a.hp || this.last < 0 || dt < 0 || dt > .16) {
      this.x = this.y = this.z = this.dx = this.dy = this.dz = 0
    } else {
      const turn = a.yaw - this.yaw
      const sn = Math.sin(a.yaw), cs = Math.cos(a.yaw)
      const x = a.vx - this.vx, z = a.vz - this.vz
      this.dx -= .91 * clamp(Math.atan2(Math.sin(turn), Math.cos(turn)), -.48, .48) + .019 * (x * cs - z * sn)
      this.dy -= .87 * clamp(a.pitch - this.pitch, -.43, .43) + .022 * (a.vy - this.vy)
      this.dz -= .027 * (x * sn + z * cs)
      const omega = 19
      const decay = Math.exp(-omega * dt)
      const u = (this.dx + omega * this.x) * dt
      const v = (this.dy + omega * this.y) * dt
      const w = (this.dz + omega * this.z) * dt
      this.x = clamp((this.x + u) * decay, -.027, .027)
      this.y = clamp((this.y + v) * decay, -.021, .021)
      this.z = clamp((this.z + w) * decay, -.021, .021)
      this.dx = (this.dx - omega * u) * decay
      this.dy = (this.dy - omega * v) * decay
      this.dz = (this.dz - omega * w) * decay
    }
    this.last = a.hp ? time : -1
    this.yaw = a.yaw
    this.pitch = a.pitch
    this.vx = a.vx
    this.vy = a.vy
    this.vz = a.vz
  }
}

export interface Section {
  p: V
  width: number
  depth: number
  motion: V
}

type Material = 'hide' | 'brass' | 'fabric' | 'vambrace' | 'cuff'
type Profile = 'palm' | 'finger' | 'arm' | 'binding' | 'linen'

export interface HandPiece {
  rings: Section[]
  tint: number
  finish: Material
  sides: number
  hint: V
  profile: Profile
  owner: number
}

const palm = 4,
  thumb = 5
const oxblood = 0x593326,
  dark = 0x39211d,
  brass = 0xb77d42
const gaussian = (v: number) => Math.exp(-v * v)
const lerp = (a: number, b: number, t: number) => a + t * (b - a)

// Unequal folds form on the compression side of the elbow, changing
// direction around the arm. The area under the outer cuff stays smooth.
export function linenFold(angle: number, length: number, side: number) {
  const along = length + 0.011 * Math.sin(2 * angle - 0.9 * side) + 0.006 * Math.cos(5 * angle + length * 16)
  const pressure = 0.5 + 0.5 * Math.cos(angle - side * 0.78)
  const gathering =
    0.115 * gaussian((along - 0.046) / 0.014) -
    0.09 * gaussian((along - 0.059) / 0.008) +
    0.086 * gaussian((along - 0.075) / 0.016) -
    0.105 * gaussian((along - 0.106 - 0.024 * Math.sin(angle + side)) / 0.011) +
    0.095 * gaussian((along - 0.134 - 0.019 * Math.sin(angle + side)) / 0.022) -
    0.081 * gaussian((along - 0.19 + 0.037 * Math.cos(angle - 0.5 * side)) / 0.013)
  const tension =
    0.034 * Math.cos(angle * 5 + length * 19 + side) +
    0.026 * Math.sin(angle * 11 - length * 11 - side) -
    0.041 * Math.pow(Math.max(0, Math.sin(angle * 7 + 0.87 * Math.sin(length * 24))), 5)
  const crease = gaussian((along - .238 - .052 * Math.sin(angle + side)) / .018)
  const fullness = gaussian((along - .269 - .061 * Math.sin(angle + side)) / .034)
  const fold = 1.15 * tension + gathering * (.72 + .89 * pressure) - .127 * crease + .087 * fullness
  return clamp(length / .026, 0, 1) * clamp(fold, -.22, .235)
}

// The two near-weapon shaders share the same tailored sleeve. The angular
// ridges use the same phase as the geometry above. Small needle holes fade
// to their area average before becoming narrower than one screen pixel.
export const sleeveShader = `
vec2 sleeveFinish(vec2 chart, float side) {
  float a=6.2831853*chart.x;
  float t=chart.y+.034*sin(2.*a-.9*side)+.018*cos(5.*a+chart.y*4.9);
  float seam=abs(t-.187);
  float dye=texture2D(clothTex,vec2(chart.x,chart.y*.78)+vec2(.082*side,.112)).g;
  float wick=texture2D(hideTex,vec2(chart.x,.6*t+.31)).g;
  float weave=clamp(.31+2.97*dye,.56,1.33);
  float fold=exp2(-sq((seam-.033)*34.))-.91*exp2(-sq(seam*46.));
  fold-=.71*exp2(-sq((t-.351-.072*sin(a+side))*24.));
  float line=abs(sin(a-.41*side+.13*sin(chart.y*6.9)));
  float returnEdge=1.-smoothstep(.016,.088,line);
  float groove=1.-smoothstep(.018,.055,line);
  float n=chart.y*113.+.61*cos(a*3.);
  float stitch=(1.-smoothstep(.008,.022,abs(line-.069)))
              *(.58+.42*sin(n)*(1.-smoothstep(.38,2.,fwidth(n))));
  float pigment=weave*(.81+.86*wick+.20*fold+.07*returnEdge-.46*groove+.24*stitch);
  float height=1.82*dye+.42*fold+.14*returnEdge-.41*groove+.28*stitch;
  return vec2(pigment,height);
}`

// Round each joint independently; wrist and fingertips retain their endpoint
// radii. Control points are in metres, in the local frame of grip or nock.
function interpolate(path: Section[], steps: number) {
  const rings: Section[] = []
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[Math.max(0, i - 1)],
      b = path[i],
      c = path[i + 1],
      d = path[Math.min(i + 2, path.length - 1)]
    for (let j = 0; j < steps; j++) {
      const t = j / steps
      const spline = (a: number, b: number, c: number, d: number) =>
        b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * b - a - 3 * c + d)))
      const p = new V(
        spline(a.p.x, b.p.x, c.p.x, d.p.x),
        spline(a.p.y, b.p.y, c.p.y, d.p.y),
        spline(a.p.z, b.p.z, c.p.z, d.p.z),
      )
      const radius = (k: 'width' | 'depth') => Math.max(0.0002, spline(a[k], b[k], c[k], d[k]))
      rings.push({ p, width: radius('width'), depth: radius('depth'), motion: b.motion })
    }
  }
  rings.push(path[path.length - 1])
  return rings
}

export class HandPattern {
  readonly pieces: HandPiece[] = []
  constructor(
    readonly draw: boolean,
    private origin: V,
    private motion: V,
  ) {
    if (draw) this.stringHand()
    else this.bowHand()
    this.sleeve()
  }

  // The baked hand skin knows about neighbouring fingers, but the bracer
  // is a separate rigid piece. Measure clearance to its actual tapered rim
  // once in glove-local coordinates, before the view model is cached.
  contactShade() {
    const rings = this.pieces.find((piece) => piece.profile === 'arm')!.rings
    const start = rings[0].p.subtract(this.origin)
    const axis = rings[2].p.subtract(rings[0].p).normalize()
    const bend = V.Distance(rings[0].p, rings[1].p)
    const span = V.Distance(rings[0].p, rings[2].p)
    return (x: number, y: number, z: number) => {
      const dx = x - start.x,
        dy = y - start.y,
        dz = z - start.z
      const along = dx * axis.x + dy * axis.y + dz * axis.z
      const radius =
        along < bend
          ? lerp(rings[0].width, rings[1].width, clamp(along / bend, 0, 1))
          : lerp(rings[1].width, rings[2].width, clamp((along - bend) / (span - bend), 0, 1))
      const radial = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along))
      const opening = Math.max(-along, radial - radius)
      const t = clamp((opening + 0.001) / 0.013, 0, 1)
      // The string hand cups the nock. The grip hand encircles a thicker
      // leather winding. Both contacts ease into the exposed knuckles.
      const pad = this.draw
        ? Math.min(Math.sqrt(x * x + z * z) - 0.002, Math.sqrt(x * x + y * y + Math.min(0, z) ** 2) - 0.005)
        : Math.sqrt(x * x + z * z) - 0.023
      return (0.39 + 0.61 * t * t * (3 - 2 * t)) * (0.61 + 0.39 * clamp(pad / 0.008, 0, 1))
    }
  }

  private at(x: number, y: number, z: number, width: number, depth = width): Section {
    return { p: this.origin.add(new V(x, y, z)), width, depth, motion: this.motion }
  }

  private piece(
    rings: Section[],
    tint: number,
    finish: Material,
    sides: number,
    hint: V,
    profile: Profile = 'binding',
    owner = -1,
  ) {
    const smooth = profile === 'finger' ? 3 : profile === 'palm' ? 4 : 1
    this.pieces.push({
      rings: smooth > 1 ? interpolate(rings, smooth) : rings,
      tint,
      finish,
      sides,
      hint,
      profile,
      owner,
    })
  }

  private bowHand() {
    const at = this.at.bind(this)
    // The heel lies to the left of the grip, with a hollow palm and a
    // broad pressure pad directly under the thumb.
    this.piece(
      [
        at(-0.046, -0.053, -0.019, 0.006, 0.009),
        at(-0.043, -0.041, -0.017, 0.015, 0.022),
        at(-0.041, -0.029, -0.015, 0.019, 0.03),
        at(-0.042, -0.011, -0.015, 0.021, 0.032),
        at(-0.043, 0.01, -0.01, 0.02, 0.031),
        at(-0.042, 0.026, -0.004, 0.018, 0.026),
        at(-0.043, 0.038, 0.001, 0.013, 0.019),
        at(-0.043, 0.045, 0.001, 0.003, 0.007),
      ],
      dark,
      'hide',
      18,
      V.Right(),
      'palm',
      palm,
    )
    for (let i = 0; i < 4; i++) {
      // The base joints describe an arch. The middle finger leads the
      // knuckles, while the little finger starts lower and turns early.
      // Keep all four pads seated on the same cylindrical winding.
      const root = [-.047, -.045, -.042, -.038][i]
      const h = [.029, .008, -.012, -.03][i]
      const r = [.0103, .0112, .0102, .0089][i]
      const lead = [-.002, .0035, .001, -.004][i]
      const arch = [0, .002, .0005, -.0015][i]
      const short = [.004, -.002, .003, .013][i]
      const drift = [-.0014, .0008, .002, .0027][i]
      const base = h + [-.003, -.002, -.004, -.007][i]
      this.piece(
        [
          at(root, base, .003 + arch, r),
          at(root + .008, lerp(base, h, .82), .021 + arch, 1.18 * r),
          at(-.025 + lead * .45, h + .003, .029 + arch, .95 * r),
          at(-.014 + lead, h + .004, .033 + arch, .905 * r),
          at(.002 + lead, h + .005, .035 + arch, 1.09 * r),
          at(.011 + lead, h + .005, .034 + arch, .914 * r),
          at(.021 + lead * .6, h + .003, .028 + short * .25, .813 * r),
          at(.031 + arch, h + .001 - drift, .021 + short * .33, .994 * r),
          at(.034 + arch, h - drift, .012 + short * .4, 1.049 * r),
          at(.033 + arch, h - .001 - drift, .003 + short * .7, .819 * r),
          at(.03, h - .003 - drift, -.009 + short, .76 * r),
          at(.026, h - .006 - drift, -.016 + short, .7 * r),
          at(.024, h - .007 - drift, -.019 + short, .48 * r),
          at(.022, h - .007 - drift, -.021 + short, .16 * r),
        ],
        i % 2 ? 0x643b2c : oxblood,
        'hide',
        14,
        V.Up(),
        'finger',
        i,
      )
    }
    // Oppose the index finger with a low diagonal thumb. The gap above
    // the web leaves a clear shelf below the arrow.
    this.piece(
      [
        at(-0.052, -0.008, -0.031, 0.016, 0.013),
        at(-0.045, 0.01, -0.037, 0.018, 0.014),
        at(-0.032, 0.022, -0.04, 0.015, 0.012),
        at(-0.019, 0.035, -0.038, 0.012, 0.011),
        at(-0.006, 0.041, -0.035, 0.013, 0.012),
        at(0.009, 0.045, -0.032, 0.0105),
        at(0.021, 0.046, -0.024, 0.0116),
        at(0.027, 0.046, -0.016, 0.0095),
        at(0.03, 0.045, -0.009, 0.0077),
        at(0.031, 0.044, -0.004, 0.003),
      ],
      0x754530,
      'hide',
      16,
      V.Up(),
      'finger',
      thumb,
    )
  }

  private stringHand() {
    const at = this.at.bind(this)
    // Offset the thinner metacarpal fan from the heel. Its little-finger
    // edge folds inward; the index side opens into the thumb web.
    this.piece(
      [
        at(0.071, -0.067, -0.048, 0.004, 0.005),
        at(0.067, -0.055, -0.049, 0.014, 0.013),
        at(0.066, -0.047, -0.051, 0.017, 0.015),
        at(0.068, -0.039, -0.053, 0.018, 0.014),
        at(0.068, -0.03, -0.055, 0.021, 0.017),
        at(0.07, -0.021, -0.054, 0.022, 0.016),
        at(0.068, -0.012, -0.054, 0.02, 0.017),
        at(0.066, -0.002, -0.051, 0.017, 0.013),
        at(0.065, 0.007, -0.047, 0.012, 0.011),
        at(0.064, 0.014, -0.041, 0.006, 0.007),
        at(0.063, 0.016, -0.039, 0.002, 0.003),
      ],
      dark,
      'hide',
      20,
      V.Right(),
      'palm',
      palm,
    )
    // Mediterranean draw. The first three finger pads curl round the
    // serving. The little finger stays tucked against the ring finger.
    for (let i = 0; i < 4; i++) {
      const root = [0.008, -0.012, -0.031, -0.049][i]
      const h = [0.01625, -0.0163, -0.0365, -0.056][i]
      const r = [0.0104, 0.0109, 0.0101, 0.009][i]
      const x = [.063, .056, .061, .068][i]
      const z = [-.055, -.064, -.058, -.047][i]
      // Stagger the first bend instead of translating one hook down
      // the serving. The longest digit bears the centre of the load.
      const joint = lerp(root, h, [.72, .57, .78, .97][i])
      const knuckle = [.031, .026, .032, .049][i]
      const reach = i === 3 ? .025 : 0
      // At full draw the lower string angles away from the nock. Carry
      // the ring finger pad farther round it than the index finger pad.
      const curl = [0, 0.002, 0.01, -0.002][i]
      const arch = [.001, -.007, -.001, .008][i]
      this.piece(
        [
          at(x + 0.011, root - 0.004, z + 0.006, 0.52 * r),
          at(x + 0.003, root - 0.001, z, 1.037 * r),
          at(x - 0.003, root, z - 0.0015, 1.207 * r),
          at(x - 0.012, root + 0.001, z + 0.004, 0.919 * r),
          at(knuckle + .009, joint, -.044 + arch, .807 * r),
          at(knuckle, joint + .001, -.039 + arch, 1.119 * r),
          at(knuckle - .005, joint + .002, -.034 + arch, 1.006 * r),
          at(.018 + .71 * reach, h, -.0245 + .4 * arch, .813 * r),
          at(0.009 + 0.83 * reach, h, -0.017, 0.79 * r),
          at(0.001 + reach, h, -0.012, 0.937 * r),
          at(-0.0055 + reach, h, -0.007, 0.914 * r),
          at(-0.009 + reach, h, 0, 0.873 * r),
          at(-0.0085 + reach, h, 0.006 + curl * 0.35, 0.77 * r),
          at(-0.006 + reach, h, 0.012 + curl * 0.85, 0.639 * r),
          at(-0.004 + reach, h, 0.015 + curl, 0.32 * r),
        ],
        i % 2 ? 0x573020 : 0x633b28,
        'hide',
        16,
        V.Up(),
        'finger',
        i,
      )
    }
    // The relaxed thumb folds on the index side of the palm, behind the
    // hook. It cannot contact either the shaft or the served string.
    this.piece(
      [
        at(0.076, -0.027, -0.054, 0.009),
        at(0.077, -0.015, -0.043, 0.0127),
        at(0.074, -0.004, -0.034, 0.0125),
        at(0.067, 0.005, -0.024, 0.0104),
        at(0.057, 0.011, -0.018, 0.0108),
        at(0.047, 0.015, -0.013, 0.0094),
        at(0.041, 0.016, -0.011, 0.0066),
        at(0.038, 0.015, -0.01, 0.003),
      ],
      oxblood,
      'hide',
      16,
      V.Up(),
      'finger',
      thumb,
    )
  }

  private sleeve() {
    const draw = this.draw
    const side = draw ? 1 : -1
    const wrist = this.origin.add(draw ? new V(0.09, -0.037, -0.078) : new V(-0.061, -0.009, -0.052))
    const axis = new V(side * (draw ? 0.53 : 0.67), draw ? -0.32 : -0.5, -0.62).normalize()
    const facing = V.Cross(axis, V.Up()).normalize().scale(-side)
    const lateral = V.Cross(axis, facing)
    const arm = (t: number, r: number, angle = 0, offset = 0, depth = r) => {
      const p = wrist
        .add(axis.scale(t))
        .add(facing.scale(offset * Math.cos(angle)))
        .add(lateral.scale(offset * Math.sin(angle)))
      return { p, width: r, depth, motion: this.motion }
    }
    // The glove contracts at the wrist and flares to take the muscle
    // volume at the elbow. The plate sits over the gathered sleeve.
    this.piece(
      [
        arm(-0.031, 0.021, 0, 0, 0.022),
        arm(-0.016, 0.031, 0, 0, 0.026),
        arm(0.006, 0.034, 0, 0, 0.031),
        arm(0.029, 0.036),
        arm(0.058, 0.039),
        arm(0.092, 0.044),
        arm(0.139, 0.051),
        arm(0.192, 0.057),
        arm(0.229, 0.062),
        arm(0.249, 0.066),
        arm(0.257, 0.067),
        arm(0.26, 0.061),
      ],
      draw ? 0x613727 : 0x583123,
      'vambrace',
      32,
      V.Up(),
      'arm',
    )
    for (const t of [0.024, 0.216]) {
      const r = 0.039 + t * 0.123
      this.piece(
        [arm(t - 0.017, r - 0.004), arm(t - 0.014, r), arm(t + 0.014, r), arm(t + 0.017, r - 0.004)],
        dark,
        'cuff',
        32,
        V.Up(),
      )
    }
    if (draw) {
      // Six pairs of eyelets along the inner wrist, linked with waxed
      // cord. Bow and string arms are not mirrored copies.
      const lace = (t: number, sign: number, r: number, rise = 0) =>
        arm(t, r, 1.01 + 0.31 * sign, 0.032 + t * 0.132 + rise)
      for (let i = 0; i <= 5; i++) {
        const t = 0.052 + i * 0.027
        for (const sign of [-1, 1]) {
          this.piece([lace(t, sign, 0.0028), lace(t + 0.006, sign, 0.0028)], brass, 'brass', 10, V.Up())
          if (i === 5) continue
          this.piece(
            [
              lace(t + 0.003, sign, 0.0015, 0.001),
              lace(t + 0.016, 0, 0.0015, 0.002 + sign * 0.0012),
              lace(t + 0.03, -sign, 0.0015, 0.001),
            ],
            0xab7843,
            'hide',
            8,
            V.Up(),
          )
        }
      }
    } else {
      this.piece(
        [arm(0.12, 0.005, 0, 0.047), arm(0.12, 0.004, 0, 0.051), arm(0.12, 0.0002, 0, 0.053)],
        brass,
        'brass',
        14,
        V.Right(),
      )
    }
    for (const offset of [-0.86, 0.86]) {
      for (let i = 0; i < 12; i++) {
        const t = 0.047 + i * 0.012
        const radius = 0.032 + t * 0.133
        this.piece(
          [arm(t, 0.00087, offset, radius), arm(t + 0.007, 0.00087, offset + 0.012, radius + 0.001)],
          0xbb8052,
          'hide',
          6,
          V.Up(),
        )
      }
    }
    const sleeve: Section[] = []
    for (let i = 0; i <= 54; i++) {
      const t = i * 0.0064
      const flare = 1 - Math.exp(-Math.max(0, t - 0.015) * 55)
      const radius = 0.055 + 0.021 * flare + 0.004 * Math.sin(t * 18 + side)
      const ring = arm(.228 + t, radius, 0, 0, radius * .96)
      // Fold back toward the shoulder after the cuff. A straight extension
      // would expose the open end of the arm at full draw or on wide screens.
      const elbow = Math.max(0, (t - .082) / .2636) ** 2
      ring.p.addInPlaceFromFloats(-side * .098 * elbow, -.206 * elbow, -.104 * elbow)
      sleeve.push(ring)
    }
    this.piece(sleeve, 0x2b3952, 'fabric', 36, V.Up(), 'linen')
    this.piece(
      [arm(0.246, 0.0655), arm(0.249, 0.0675), arm(0.256, 0.0685), arm(0.26, 0.065)],
      0x3e251c,
      'hide',
      32,
      V.Up(),
    )
  }
}
