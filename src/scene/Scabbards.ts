import { Quaternion, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { moveCircle } from '../core/collision'
import type { Actor, Maze } from '../core/types'
import type { Parts } from './Atelier'
import type { Spine } from './Doublet'
import { perpendicular } from './LimbSkin'

const hide = 0x60311f,
  edge = 0xa36034,
  gilt = 0xe8af56,
  bronze = 0xaf7035

// Limit the whole shoulder lean at stone before tucking the mounting
// plate. Compressing the plate alone would push it through the mantle.
export function fitHarness(a: Actor, maze: Maze, center: number, lean: number) {
  const sn = Math.sin(a.yaw),
    cs = Math.cos(a.yaw)
  const torso = moveCircle(
    maze,
    a,
    { x: (cs * center + sn * lean) * a.scale, z: (cs * lean - sn * center) * a.scale },
    0.39 * a.scale,
  )
  const x = (torso.x - a.x) / a.scale
  const z = (torso.z - a.z) / a.scale
  return { center: cs * x - sn * z, lean: sn * x + cs * z }
}

/** Two empty sheaths carried on one rigid X mount. Only the short leather
 * stays to the belt and shoulder caps flex with the torso. */
export function scabbards(
  parts: Parts,
  spine: Spine,
  againstWall: (p: V, radius: number) => V,
  impact: number,
) {
  const s = spine.scale
  const up = spine.upper.subtract(spine.hip).normalize()
  const cross = spine.at(1, 0.29, 0).subtract(spine.at(0, 0.29, 0))
  const back = V.Cross(up, cross).normalize()
  const right = V.Cross(back, up)
  const mid = spine.at(0, 0.286, -0.265 - 0.02 * impact)
  const point = (x: number, y: number, z: number) =>
    mid.add(right.scale(s * x)).addInPlace(up.scale(s * y)).addInPlace(back.scale(s * z))

  // Move both sheaths as one when brushing stone. Padding includes the
  // brass mouth and chape. The crossing keeps its depth through turns.
  for (const x of [-0.16, 0.16]) {
    for (const y of [-0.195, 0.195]) {
      const corner = point(x, y, 0.043)
      mid.addInPlace(againstWall(corner.clone(), 0.06).subtract(corner))
    }
  }

  for (const side of [-1, 1]) {
    const axis = up.scale(0.79).addInPlace(right.scale(side * 0.613)).normalize()
    const width = V.Cross(axis, back)
    const orientation = Quaternion.RotationQuaternionFromAxis(width, axis, back)
    const layer = side === 1 ? 0.037 : 0
    const at = (h: number, w = 0, d = 0) =>
      mid.add(axis.scale(h * s)).addInPlace(back.scale((d + layer) * s)).addInPlace(width.scale(w * s))
    const strip = (batch: Parts['hide'], h: number, w: number, length: number, depth: number, color: number) =>
      batch.add(at(h), w * s, length * s, depth * s, color, orientation)

    for (const end of [-1, 1]) {
      const upper = end > 0
      const anchor = upper ? spine.at(0.177 * side, 0.478, -0.053) : spine.at(-0.114 * side, 0.075, -0.088)
      const band = at(0.185 * end, 0, -0.012)
      const y = band.subtract(anchor).normalize()
      const x = perpendicular(y, width)
      const pose = Quaternion.RotationQuaternionFromAxis(x, y, V.Cross(x, y))
      parts.hide.add(V.Lerp(anchor, band, 0.5), 0.054 * s, V.Distance(anchor, band), 0.013 * s, hide, pose)
    }

    strip(parts.hide, 0, 0.088, 0.46, 0.031, hide)
    // Raised welts, a black recess at the open mouth, and paired gilt collars.
    for (const j of [-1, 1]) {
      parts.hide.link(at(-0.191, j * 0.034, 0.009), at(0.198, j * 0.034, 0.009), 0.006 * s, edge)
      strip(parts.brass, j * 0.19, 0.092, 0.012, 0.035, gilt)
      strip(parts.hide, j * 0.153, 0.091, 0.038, 0.034, 0x331b19)
      parts.rivet.add(at(j * 0.153, 0, 0.017), 0.016 * s, 0.016 * s, 0.01 * s, gilt, orientation)
    }
    strip(parts.brass, 0.232, 0.101, 0.024, 0.043, bronze)
    strip(parts.brass, 0.245, 0.104, 0.007, 0.045, gilt)
    strip(parts.hide, 0.249, 0.088, 0.004, 0.029, 0x170e0f)
    strip(parts.brass, -0.229, 0.089, 0.032, 0.036, bronze)
    strip(parts.brass, -0.247, 0.073, 0.012, 0.031, gilt)
  }

  // A lozenge lock joins the straps and echoes the red scarf.
  const diagonal = up.add(right).normalize()
  const frame = Quaternion.RotationQuaternionFromAxis(V.Cross(diagonal, back), diagonal, back)
  parts.cut.add(point(0, 0, 0.057), 0.112 * s, 0.112 * s, 0.014 * s, gilt, frame)
  parts.cut.add(point(0, 0, 0.066), 0.089 * s, 0.089 * s, 0.008 * s, 0x482824, frame)
  parts.cut.add(point(0, 0, 0.072), 0.064 * s, 0.064 * s, 0.008 * s, bronze, frame)
  parts.rivet.add(point(0, 0, 0.077), 0.049 * s, 0.049 * s, 0.024 * s, 0xd5291b, frame)
}
