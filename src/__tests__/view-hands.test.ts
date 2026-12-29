import { expect, it } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { Scene } from '@babylonjs/core/scene'
import type { Lighting } from '../scene/Lighting'
import { ViewBow } from '../scene/ViewBow'
import { HandPattern } from '../scene/ViewHands'

it('wraps all four fingers and the opposing thumb around the leather handle', () => {
  const pattern = new HandPattern(false, Vector3.Zero(), Vector3.Zero())
  const fingers = pattern.pieces.filter((piece) => piece.profile === 'finger')
  expect(fingers).toHaveLength(5)
  for (const { rings } of fingers) {
    // Measure the nearest pad on each digit, including between joints.
    const reach = Math.min(...rings.map(({ p, depth }) => Math.hypot(p.x, p.z) - depth))
    expect(reach).toBeGreaterThan(0.019)
    expect(reach).toBeLessThan(0.025)
  }
  // The thumb approaches the handle from behind, the fingers from in front.
  const middle = fingers.map(({ rings }) => rings[Math.floor(rings.length / 2)].p.z)
  expect(middle.filter((z) => z > 0)).toHaveLength(4)
  expect(middle.filter((z) => z < 0)).toHaveLength(1)
})

it('hooks three fingertips around the nock without pinching the shaft', () => {
  const nock = new Vector3(0.031, 0.074, -0.234)
  const travel = new Vector3(0, 0, -0.437)
  const pattern = new HandPattern(true, nock, travel)
  const fingers = pattern.pieces.filter((piece) => piece.profile === 'finger')
  const pads = fingers.map(({ rings }) => {
    let string = Infinity,
      shaft = Infinity
    for (const { p, width, depth, motion } of rings) {
      expect(motion.equals(travel)).toBe(true)
      const q = p.subtract(nock)
      string = Math.min(string, Math.hypot(q.x, q.z) - depth)
      shaft = Math.min(shaft, Math.hypot(q.x, q.y) - width)
    }
    expect(shaft).toBeGreaterThan(0.005)
    return string
  })
  expect(pads.filter((d) => Math.abs(d) < 0.002)).toHaveLength(3)
  expect(Math.min(...pads)).toBeGreaterThan(-0.0015)
})

it('uploads bounded contact shading and limits uncurling to the string hand', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const bow = new ViewBow(scene, { moon: Vector3.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    const texture = mesh.getVerticesData('tailoring')!
    const flex = mesh.getVerticesData('flex')!
    expect(texture).toHaveLength(mesh.getTotalVertices() * 3)
    expect(texture.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true)
    let shade = 1,
      light = 0,
      release = 0
    for (let i = 0; i < mesh.getTotalVertices(); i++) {
      const j = i * 3
      if (texture[j + 1]) {
        shade = Math.min(shade, texture[j])
        light = Math.max(light, texture[j])
      }
      if (texture[j + 2] > 0) {
        if (!texture[j + 1] || flex[4 * i + 2] >= 0) throw Error('Non-drawing geometry marked to uncurl')
        release++
      }
    }
    expect(shade).toBeLessThan(0.5)
    expect(light).toBeGreaterThan(0.95)
    expect(release).toBeGreaterThan(0)
    bow.dispose()
    expect(scene.meshes).toHaveLength(0)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('joins each palm and every fingertip into one oriented closed skin without pinholes or detached caps', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    new ViewBow(scene, { moon: Vector3.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    const p = mesh.getVerticesData('position')!
    const n = mesh.getVerticesData('normal')!
    const flex = mesh.getVerticesData('flex')!
    const tags = mesh.getVerticesData('tailoring')!
    const triangles = mesh.getIndices()!
    const count = mesh.getTotalVertices()
    expect(count).toBeLessThan(65536)
    const parent = Uint32Array.from({ length: count }, (_, i) => i)
    const root = (i: number) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]]
        i = parent[i]
      }
      return i
    }
    const sides = new Map<number, number>()
    let maxGradient = 0
    const isHand = (i: number) => tags[i * 3 + 1] !== 0
    // Both hands can curl along -Z. Use the view shader's part tag.
    const draws = (i: number) => flex[4 * i + 3] >= 20
    const faces = [0, 0]
    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i]
      if (!isHand(a)) continue
      faces[Number(draws(a))]++
      const A = Vector3.FromArray(p, a * 3)
      const AB = Vector3.FromArray(p, triangles[i + 1] * 3).subtract(A)
      const AC = Vector3.FromArray(p, triangles[i + 2] * 3).subtract(A)
      if (!(Vector3.Cross(AB, AC).lengthSquared() > 1e-20)) throw Error('Degenerate glove triangle')
      for (let j = 0; j < 3; j++) {
        const u = triangles[i + j],
          v = triangles[i + ((j + 1) % 3)]
        if (!isHand(v) || draws(u) !== draws(v)) throw Error('Mixed glove slice')
        parent[root(u)] = root(v)
        // Each physical edge must have exactly two oppositely wound faces.
        // Do not weld by position: coincident detached rings are a regression.
        const edge = Math.min(u, v) * count + Math.max(u, v)
        const orientation = u < v ? 1 : -1
        const existing = sides.get(edge)
        if (existing === undefined) sides.set(edge, orientation)
        else if (existing === -orientation) sides.set(edge, 0)
        else throw Error('Duplicate or inconsistently wound glove edge')
        maxGradient = Math.max(maxGradient, Math.abs(tags[u * 3 + 2] - tags[v * 3 + 2]))
      }
    }
    expect([...sides.values()].every((value) => value === 0)).toBe(true)
    expect(maxGradient).toBeLessThan(0.14)
    const connected = [new Set<number>(), new Set<number>()],
      vertices = [0, 0]
    let grip = Infinity,
      shaft = Infinity,
      string = Infinity
    for (let i = 0; i < count; i++) {
      if (!isHand(i)) continue
      const hand = Number(draws(i)),
        j = i * 3
      const length = Math.hypot(n[j], n[j + 1], n[j + 2])
      if (!(Math.abs(length - 1) < 0.0001)) throw Error('Invalid glove normal')
      connected[hand].add(root(i))
      vertices[hand]++
      if (!hand) grip = Math.min(grip, Math.hypot(p[j], p[j + 2]))
      else {
        shaft = Math.min(shaft, Math.hypot(p[j] - 0.031, p[j + 1] - 0.074))
        string = Math.min(string, Math.hypot(p[j] - 0.031, p[j + 2] + 0.234))
      }
    }
    for (const hand of [0, 1]) {
      expect(connected[hand].size).toBe(1)
      // Euler characteristic two rules out accidental bridges between digits.
      expect(vertices[hand] - faces[hand] / 2).toBe(2)
    }
    expect(grip).toBeGreaterThan(0.021)
    expect(grip).toBeLessThan(0.025)
    expect(shaft).toBeGreaterThan(0.005)
    expect(string).toBeGreaterThan(0.0012)
    expect(string).toBeLessThan(0.004)
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('darkens the leather at the bracer opening while leaving exposed knuckles in the light', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const bow = new ViewBow(scene, { moon: Vector3.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    const p = mesh.getVerticesData('position')!
    const tags = mesh.getVerticesData('tailoring')!
    const flex = mesh.getVerticesData('flex')!
    const uv = mesh.getVerticesData('uv')!
    // Check the uploaded shading against the actual bracer vertices.
    // No assumptions about the hand mesh's ordering or the worker path.
    for (const hand of [0, 20]) {
      const rim: number[] = []
      for (let i = 0; i < mesh.getTotalVertices(); i++) {
        if (flex[4 * i + 3] === hand + 7 && uv[2 * i + 1] < 0.13) rim.push(3 * i)
      }
      expect(rim.length).toBeGreaterThan(0)
      let contact = 0,
        shadow = 0,
        open = 0,
        transition = 0
      for (let i = 0; i < mesh.getTotalVertices(); i++) {
        const k = 3 * i
        if (!tags[k + 1] || flex[4 * i + 3] !== hand + 1) continue
        let d2 = Infinity
        for (const j of rim) {
          const dx = p[k] - p[j],
            dy = p[k + 1] - p[j + 1],
            dz = p[k + 2] - p[j + 2]
          d2 = Math.min(d2, dx * dx + dy * dy + dz * dz)
        }
        if (d2 < 0.003 ** 2) {
          contact++
          shadow += tags[k]
        } else if (d2 < 0.012 ** 2 && tags[k] > 0.58 && tags[k] < 0.86) {
          transition++
        } else if (d2 > 0.032 ** 2 && tags[k] > 0.96) open++
      }
      expect(contact).toBeGreaterThan(12)
      expect(shadow / contact).toBeLessThan(0.63)
      expect(transition).toBeGreaterThan(12)
      expect(open).toBeGreaterThan(150)
    }
    bow.dispose()
  } finally {
    scene.dispose()
    engine.dispose()
  }
})

it('keeps three distinct flights on the shaft with swept, separated tips and an unbroken root', () => {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  try {
    const bow = new ViewBow(scene, { moon: Vector3.Up(), lamps: [] } as unknown as Lighting)
    const mesh = scene.getMeshByName('first person recurve')!
    expect(scene.meshes).toHaveLength(1)
    expect(mesh.subMeshes).toHaveLength(1)
    const p = mesh.getVerticesData('position')!
    const flex = mesh.getVerticesData('flex')!
    const uv = mesh.getVerticesData('uv')!
    const faces = mesh.getIndices()!
    const flight = (i: number) => flex[4 * i + 3] === 16
    const radius = (i: number) => Math.hypot(p[3 * i] - 0.031, p[3 * i + 1] - 0.074)
    const cuts = [new Map<number, number[]>(), new Map<number, number[]>(), new Map<number, number[]>()]
    const nock = -0.234
    for (let i = 0; i < mesh.getTotalVertices(); i++) {
      if (!flight(i)) continue
      const x = p[3 * i] - 0.031,
        y = p[3 * i + 1] - 0.074,
        z = p[3 * i + 2] - nock
      const vane = (Math.round((Math.atan2(x, y) * 1.5) / Math.PI) + 3) % 3
      const u = uv[2 * i],
        v = uv[2 * i + 1]
      if (radius(i) > 0.022 || z < 0.039 || z > 0.177 || Math.abs(flex[4 * i + 2] + 0.437) > 0.00001)
        throw Error('Detached or oversized fletching')
      if (v === 0 && radius(i) > 0.0051) throw Error('Quill outside the shaft')
      if (v === 1) {
        const ends = cuts[vane].get(u) ?? []
        ends.push(z)
        cuts[vane].set(u, ends)
      }
    }
    const patterns = new Set<string>()
    for (const cut of cuts) {
      const splits = Array.from(cut, ([u, ends]) => (ends.length === 2 ? u : null)).filter((u) => u !== null)
      expect(splits.length).toBeGreaterThan(3)
      patterns.add(splits.join(','))
    }
    expect(patterns.size).toBe(3)
    for (let i = 0; i < faces.length; i += 3) {
      const a = faces[i],
        b = faces[i + 1],
        c = faces[i + 2]
      if (!flight(a)) continue
      const z = p[3 * a + 2],
        r = radius(a)
      const area = (p[3 * b + 2] - z) * (radius(c) - r) - (p[3 * c + 2] - z) * (radius(b) - r)
      if (!(area > 0))
        throw Error(
          'Folded feather triangle ' + [a, b, c] + ' at ' + uv[2 * a] + ' u / ' + uv[2 * a + 1] + ' v',
        )
    }
    bow.dispose()
  } finally {
    scene.dispose()
    engine.dispose()
  }
})
