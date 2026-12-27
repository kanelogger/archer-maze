import { expect, it } from 'vitest'
import { Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Palette, Skin } from '../scene/LimbSkin'

function transform(palette: Float32Array, offset: number, p: V) {
  const coordinate = (i: number) =>
    p.x * palette[i] + p.y * palette[i + 3] + p.z * palette[i + 6] + palette[i + 9]
  return new V(coordinate(offset), coordinate(offset + 1), coordinate(offset + 2))
}

it.each(['arm', 'leg'] as const)('retains %s volume and continuous weights at deep flexion', (binding) => {
  const pose = new Palette()
  const skin = new Skin()
  const offsets = Array.from({ length: 201 }, (_, i) => skin.point(binding, (i - 100) / 1000, 0))
  const upper = binding === 'arm' ? 0.328 : 0.445
  const lower = binding === 'arm' ? 0.342 : 0.429
  const start = skin.point(binding, upper, 0)
  const end = skin.point(binding, -lower, 0)
  skin.seal()
  const a = new V(0, upper, 0)
  for (let degrees = 0; degrees <= 150; degrees += 5) {
    const angle = (degrees * Math.PI) / 180
    const b = new V(0, -lower * Math.cos(angle), lower * Math.sin(angle))
    pose.bend(a, V.Zero(), b, V.Right(), 1, upper, lower, V.Up())
    const bones = skin.evaluate(pose)
    expect(V.Distance(transform(bones, start, a), a)).toBeLessThan(0.001)
    expect(V.Distance(transform(bones, end, new V(0, -lower, 0)), b)).toBeLessThan(0.001)
    const radius = 0.07
    const ring = offsets[100]
    const width = V.Distance(
      transform(bones, ring, new V(0, 0, radius)),
      transform(bones, ring, new V(0, 0, -radius)),
    )
    expect(width / (radius * 2)).toBeGreaterThan(0.86)
    expect(width / (radius * 2)).toBeLessThan(1.08)
    let previous = transform(bones, offsets[0], new V(0, -0.1, -radius))
    for (let i = 1; i < offsets.length; i++) {
      const point = transform(bones, offsets[i], new V(0, (i - 100) / 1000, -radius))
      if (!(V.Distance(point, previous) < 0.006)) throw Error('A discontinuity opened across the joint')
      previous = point
    }
  }
})

it('opens the hooked fingers on release, keeps the palm anchored, then closes them again', () => {
  const pose = new Palette()
  const skin = new Skin()
  const palm = skin.finger(0, 0)
  const fingertip = skin.finger(0, 1)
  skin.seal()
  const contact = new V(-0.014, 0.024, 0.004)
  const base = new V(0.052, 0.024, 0.006)
  for (const extension of [0, 0.5, 1, 0]) {
    pose.hand(V.Zero(), V.Right(), V.Up(), V.Forward(), 1, extension)
    const m = skin.evaluate(pose)
    expect(V.Distance(transform(m, palm, base), base)).toBeLessThan(0.001)
    const distance = V.Distance(transform(m, fingertip, contact), contact)
    if (!extension) expect(distance).toBeLessThan(0.001)
    else expect(distance).toBeGreaterThan(0.04 * extension)
  }
})

it('rolls the sole at the ball of the foot while the heel keeps its planted transform', () => {
  const pose = new Palette()
  const skin = new Skin()
  const heel = new V(0, -0.09, -0.065)
  const toe = new V(0, -0.07, 0.2)
  const heelOffset = skin.point('shoe', heel.y, heel.z)
  const toeOffset = skin.point('shoe', toe.y, toe.z)
  skin.seal()
  const pitch = 0.33
  const up = new V(0, Math.cos(pitch), Math.sin(pitch))
  const ahead = V.Cross(V.Right(), up)
  pose.shoe(V.Zero(), V.Right(), up, ahead, 1)
  const m = skin.evaluate(pose)
  const rigid = (p: V) => p.y * up.y + p.z * ahead.y
  expect(transform(m, heelOffset, heel).y).toBeCloseTo(rigid(heel), 4)
  expect(transform(m, toeOffset, toe).y).toBeGreaterThan(rigid(toe) + 0.01)
})
