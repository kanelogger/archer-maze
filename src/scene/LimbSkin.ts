import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { clamp } from '../core/math'

export type Binding = 'arm' | 'leg' | 'hand' | 'shoe' | 'rigid'

const stride = 12
const bones = 11 // palm plus two bending links for each digit
const curve = (v: number) => {
  const t = clamp(v, 0, 1)
  return t * t * (3 - 2 * t)
}

export function perpendicular(axis: V, hint: V) {
  const cross = V.Cross(axis, hint)
  if (cross.lengthSquared() < 1e-6) {
    return V.Cross(axis, Math.abs(axis.y) < 0.8 ? V.Up() : V.Forward()).normalize()
  }
  return V.Cross(cross, axis).normalize()
}

interface Weights {
  a: number
  b: number
  c: number
  second: number
  third: number
}

/**
 * Bind smooth weights rather than snapping to the nearest bone. Points on a
 * cross-section usually share a transform, so evaluate each unique blend once.
 */
export class Skin {
  readonly offsets: number[] = []
  private readonly blends: Weights[] = []
  private readonly slots = new Map<string, number>()
  private transforms = new Float32Array(0)

  private bind(a: number, b: number, c: number, second: number, third: number) {
    if (second + third < 1e-6) return a * stride
    if (second > 1 - 1e-6) return b * stride
    if (third > 1 - 1e-6) return c * stride
    const key = [a, b, c, second, third].join(',')
    const cached = this.slots.get(key)
    if (cached !== undefined) return cached
    const offset = (bones + this.blends.length) * stride
    this.blends.push({ a: a * stride, b: b * stride, c: c * stride, second, third })
    this.slots.set(key, offset)
    return offset
  }

  // Each finger flexes first at its knuckle, then at the middle phalanx.
  finger(digit: number, station: number) {
    const proximal = curve((station - 0.03) / 0.34)
    const distal = curve((station - 0.35) / 0.36)
    return this.bind(0, 1 + digit * 2, 2 + digit * 2, proximal * (1 - distal), distal)
  }

  point(binding: Binding, y: number, z: number) {
    if (binding === 'hand' || binding === 'rigid') return 0
    if (binding === 'shoe') {
      const ankle = 0.69 * curve((y + 0.015) / 0.088) * curve((0.095 - z) / 0.084)
      const toe = curve((z - 0.095) / 0.069)
      return this.bind(0, 1, 2, ankle, toe)
    }
    const lower = binding === 'arm' ? 0.342 : 0.429
    if (y < -0.2) return this.bind(2, 3, 3, curve((-y - lower + 0.046) / 0.056), 0)
    const radius = binding === 'arm' ? 0.113 : 0.143
    const t = curve((radius - y) / (2 * radius))
    // Quadratic basis across the two shafts and the volume-preserving hinge.
    return this.bind(0, 1, 2, 2 * t * (1 - t), t * t)
  }

  seal() {
    this.transforms = new Float32Array((bones + this.blends.length) * stride)
    this.slots.clear()
  }

  evaluate(pose: Palette) {
    const base = pose.data,
      out = this.transforms
    out.set(base)
    let k = base.length
    for (let i = 0; i < this.blends.length; i++) {
      const { a, b, c, second, third } = this.blends[i]
      const first = 1 - second - third
      for (let j = 0; j < stride; j++) {
        out[k++] = base[a + j] * first + base[b + j] * second + base[c + j] * third
      }
    }
    return out
  }
}

/** Articulated bind-space transforms, shared by the garment and its trim. */
export class Palette {
  readonly data = new Float32Array(bones * stride)
  private readonly shank = V.Up()
  compression = 0
  innerX = 0
  innerZ = 0

  private write(i: number, p: V, x: V, y: V, z: V, s: number) {
    const a = this.data,
      m = i * stride
    a[m] = x.x * s
    a[m + 1] = x.y * s
    a[m + 2] = x.z * s
    a[m + 3] = y.x * s
    a[m + 4] = y.y * s
    a[m + 5] = y.z * s
    a[m + 6] = z.x * s
    a[m + 7] = z.y * s
    a[m + 8] = z.z * s
    a[m + 9] = p.x
    a[m + 10] = p.y
    a[m + 11] = p.z
  }

  waist(center: V, yaw: number, scale: number) {
    const c = Math.cos(yaw), s = Math.sin(yaw)
    this.write(0, center, new V(c, 0, -s), V.Up(), new V(s, 0, c), scale)
  }

  bend(a: V, pivot: V, b: V, side: V, scale: number, upper: number, lower: number, endUp: V) {
    const up = a.subtract(pivot).normalize()
    const back = pivot.subtract(b).normalize()
    this.shank.copyFrom(back)
    const lateral = perpendicular(up, side)
    const turn = Quaternion.Identity()
    Quaternion.FromUnitVectorsToRef(up, back, turn)
    const distal = lateral.applyRotationQuaternion(turn)
    const middle = up.add(back)
    if (middle.lengthSquared() < 1e-5) middle.copyFrom(lateral)
    middle.normalize()
    const midX = perpendicular(middle, lateral.add(distal))

    // A naive linear blend narrows a bent elbow on the inside of the arc.
    // Restore the lost radius in the bending plane, then shift the cap a
    // few mm outwards so the pinched fabric settles into the crook.
    const inside = up.subtract(back).normalize()
    const flex = 1 - Math.sqrt(Math.max(0, (1 + V.Dot(up, back)) / 2))
    this.innerX = V.Dot(inside, midX)
    this.innerZ = V.Dot(inside, V.Cross(midX, middle))
    this.compression = clamp(flex * 2.35, 0, 1)
    const bulge = (v: V) => v.add(inside.scale(V.Dot(v, inside) * flex * 0.85))
    const cap = pivot.subtract(inside.scale(scale * flex * 0.023))
    this.write(
      0,
      pivot,
      lateral,
      up.scale(V.Distance(a, pivot) / (upper * scale)),
      V.Cross(lateral, up),
      scale,
    )
    this.write(1, cap, bulge(midX), middle, bulge(V.Cross(midX, middle)), scale)
    this.write(
      2,
      pivot,
      distal,
      back.scale(V.Distance(b, pivot) / (lower * scale)),
      V.Cross(distal, back),
      scale,
    )

    // Roll the cuff into the palm/boot while keeping its centre at the joint.
    const axis = V.Lerp(back, endUp, 0.38).normalize()
    const x = perpendicular(axis, distal)
    this.write(3, b.add(axis.scale(lower * scale)), x, axis, V.Cross(x, axis), scale)
  }

  shoe(origin: V, x: V, y: V, z: V, scale: number) {
    this.write(0, origin, x, y, z, scale)
    const ankleX = perpendicular(this.shank, x)
    this.write(1, origin, ankleX, this.shank, V.Cross(ankleX, this.shank), scale)
    // The heel rises before the toe leaves the ground. Flex the vamp around
    // the ball of the foot rather than levering the entire sole into the floor.
    const bend = clamp(-z.y * 0.68, 0, 0.26)
    const c = Math.cos(bend),
      s = Math.sin(bend)
    const toeY = y.scale(c).subtract(z.scale(s))
    const toeZ = z.scale(c).add(y.scale(s))
    const shifted = origin
      .add(y.subtract(toeY).scale(-0.058 * scale))
      .addInPlace(z.subtract(toeZ).scale(0.096 * scale))
    this.write(2, shifted, x, toeY, toeZ, scale)
  }

  hand(origin: V, x: V, y: V, z: V, scale: number, release: number, pull = 0, easeGrip = 0) {
    this.write(0, origin, x, y, z, scale)
    if (release <= 0) {
      for (let i = 1; i < bones; i++) this.data.copyWithin(i * stride, 0, stride)
      if (easeGrip > 0) {
        // The bow bears against the heel of the thumb. Keep the index
        // wrapped while the other fingertips slide round the grip. Each
        // joint rotates about the handle, preserving the inner clearance.
        for (let i = 0; i < 4; i++) {
          const angle = easeGrip * (.042 + .031 * i + .023 * i * i)
          for (let j = 0; j < 2; j++) {
            const turn = j ? angle : .26 * angle
            const c = Math.cos(turn), s = Math.sin(turn)
            const k = (1 + 2 * i + j) * stride
            for (let d = 0; d < 3; d++) {
              this.data[k+d] = c * this.data[d] + s * this.data[d+6]
              this.data[k+d+6] = c * this.data[d+6] - s * this.data[d]
            }
          }
        }
      } else if (pull > 0) {
        // The two lengths of serving meet at different angles above and
        // below the arrow. The ring finger follows the steeper lower
        // displacement. Keep the thumb and little finger off the string.
        const strength = pull * (.72 + .28 * pull)
        for (let i = 0; i < 3; i++) {
          const depth = strength * (i === 0 ? .0124 : i === 1 ? .008 : .0173) * scale
          for (let j = 0; j < 2; j++) {
            const k = (i * 2 + 1 + j) * stride + 9
            const advance = j ? depth : depth * .38
            this.data[k] += z.x * advance
            this.data[k + 1] += z.y * advance
            this.data[k + 2] += z.z * advance
          }
        }
      }
      return
    }
    for (let i = 0; i < 5; i++) {
      const thumb = i === 4
      const curl = release * (thumb ? -.136 : i === 3 ? .35 : 1.04 - i * .085)
      const at = (a: number) => ({
        dx: x.scale(Math.cos(a)).subtract(z.scale(Math.sin(a))),
        dz: x.scale(Math.sin(a)).add(z.scale(Math.cos(a))),
      })
      const proximal = at(curl)
      const distal = at(curl * (thumb ? 1.38 : 1.88))
      const knuckle = origin
        .add(x.subtract(proximal.dx).scale(scale * (thumb ? .032 : .041)))
        .addInPlace(z.subtract(proximal.dz).scale(scale * (thumb ? -.034 : .008)))
      const finger = knuckle
        .add(proximal.dx.subtract(distal.dx).scale(scale * (thumb ? .021 : .016)))
        .addInPlace(proximal.dz.subtract(distal.dz).scale(scale * (thumb ? -.027 : .021)))
      this.write(1 + i * 2, knuckle, proximal.dx, y, proximal.dz, scale)
      this.write(2 + i * 2, finger, distal.dx, y, distal.dz, scale)
    }
  }
}
