import { expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import type { GlowLayer } from '@babylonjs/core/Layers/glowLayer'
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Matrix, Vector3 as V } from '@babylonjs/core/Maths/math.vector'
import { Scene } from '@babylonjs/core/scene'
import { visibleFaces } from '../core/Courtyard'
import { GameSimulation } from '../core/GameSimulation'
import { hasLineOfSight } from '../core/collision'
import { cell, center } from '../core/maze'
import { cameraPose } from '../core/cameraPose'
import { commandFromKeys } from '../core/soloReplay'
import { STEP } from '../config/balance'
import { lampMount, lanternSite, Lanterns, type FallenLamp } from '../scene/Lanterns'
import { LampDebris } from '../scene/LampDebris'
import { buildRuins } from '../scene/Ruins'
import { StickmanRig } from '../scene/StickmanRig'
import type { Lighting } from '../scene/Lighting'

function fixture(side: number) {
  const engine = new NullEngine()
  const scene = new Scene(engine)
  const game = new GameSimulation(42)
  const face = visibleFaces(game.maze).find((f) => Math.round((2 * f.yaw) / Math.PI + 4) % 4 === side)!
  const p = center(face.cell)
  const camera = new FreeCamera('close-up', new V(p.x, 1.6, p.z), scene)
  const debris = new LampDebris(scene, game)
  const { mesh, mat } = debris['batch']
  const lamp = (id: number, at: number, u: number): FallenLamp => ({
    ...lanternSite(id, face.point(u, 2.51, lampMount.emitterDepth), side),
    at,
    speed: 47.98,
  })
  const frame = (events: FallenLamp[], time: number) => {
    debris.render(events, time)
    const n = mesh.isEnabled() ? mesh.thinInstanceCount : 0
    const { matrices, colors } = debris['batch'].staticInstances()
    return { array: matrices.slice(0, 16 * n), tints: colors.slice(0, 4 * n), n }
  }
  return { engine, scene, game, face, camera, lamp, frame, mesh, mat, debris }
}

it.each([0, 1, 2, 3])('grounds fragments and places stains on the real masonry and paving for side %i', (side) => {
  const { engine, scene, game, lamp, frame, mesh, face } = fixture(side)
  try {
    const event = lamp(23 + side, 3.75, side % 2 ? 1.18 : -0.8)
    const wall = face.point(side % 2 ? 1.18 : -0.8, event.site.y, 0)
    const positions = mesh.getVerticesData('position')!,
      parts = mesh.getVerticesData('part')!
    const points = Array.from({ length: parts.length }, (_, i) => V.FromArray(positions, 3 * i))
    const v = V.Zero()
    const route = [event]
    expect(scene.meshes).toHaveLength(1)
    expect(mesh.subMeshes).toHaveLength(1)
    expect(mesh.getTotalIndices() / 3).toBeLessThanOrEqual(36)
    expect(mesh.isEnabled()).toBe(false)
    expect(frame(route, event.at - 0.01).n).toBe(0)
    expect(frame(route, event.at + 0.45).n).toBe(18)
    let falling = 0,
      settled = 0,
      soot = 0,
      oil = 0
    for (let tick = 0; tick <= 144; tick++) {
      const { array, tints, n } = frame(route, event.at + tick / 60)
      for (let j = 0; j < n; j++) {
        const m = Matrix.FromArray(array, 16 * j)
        const kind = Math.floor(tints[4 * j + 3])
        let minimum = Infinity
        for (let i = 0; i < points.length; i++) {
          if (parts[i] !== Math.min(2, kind)) continue
          V.TransformCoordinatesToRef(points[i], m, v)
          minimum = Math.min(v.y, minimum)
          if (v.y < 0 || !Number.isFinite(v.x + v.y + v.z) || game.maze.walls[cell(v)])
            throw Error('Escaped fragment')
          if (kind === 2) {
            const gap = (v.x - wall.x) * event.normal.x + (v.z - wall.z) * event.normal.z
            if (gap < 0.001 || gap > 0.005) throw Error('Detached wall stain')
          }
        }
        if (kind === 2) soot++
        else if (kind === 3) {
          if (minimum < 0.0008 || minimum > 0.0018) throw Error('Detached oil')
          oil++
        } else if (tick === 144) {
          expect(minimum).toBeCloseTo(0.002, 5)
          settled++
        } else if (minimum > 1) falling++
      }
    }
    expect(soot).toBe(145)
    expect(oil).toBeGreaterThan(80)
    expect(falling).toBeGreaterThan(100)
    expect(settled).toBe(17)
    expect(game.tick).toBe(0)
  } finally {
    engine.dispose()
  }
})

it('seeks and replaces a break without replaying impulses, reuploading still geometry or leaving a dormant draw', () => {
  const { engine, mesh, mat, lamp, frame, camera } = fixture(1)
  try {
    const first = lamp(17, 14.52, 0.11),
      other = lamp(3, 14.84, -0.71)
    const source = structuredClone([first, other])
    const encounter = frame([first], 14.92)
    const buffers = mesh.getVertexBuffer('world0')
    const both = frame([first, other], 15.26)
    expect(both.n).toBe(37)
    expect(frame([other], 14.92)).not.toEqual(encounter)
    expect(frame([first], 14.92)).toEqual(encounter)
    expect(frame([first, other], 15.26)).toEqual(both)
    const rest = frame(source, 18)
    expect(rest.n).toBe(38)
    const before = mat.serialize().vectors4.climate
    const upload = vi.spyOn(mesh, 'thinInstanceBufferUpdated')
    expect(frame(source, 29)).toEqual(rest)
    expect(upload).not.toHaveBeenCalled()
    const after = mat.serialize().vectors4.climate
    expect(after[1]).toBeGreaterThan(before[1])
    expect(frame([], 0).n).toBe(0)
    expect(mesh.isEnabled()).toBe(false)
    expect(frame([first, other], 15.26)).toEqual(both)
    expect(frame(source, 100).n).toBe(0)
    expect(frame(source, 18)).toEqual(rest)
    camera.position.x += 24
    expect(frame(source, 18).n).toBe(0)
    camera.position.x -= 24
    expect(frame(source, 18)).toEqual(rest)
    expect(mesh.getVertexBuffer('world0')).toBe(buffers)
    expect([first, other]).toEqual(source)
  } finally {
    engine.dispose()
  }
})

function plates() {
  const set = fixture(0)
  const event = set.lamp(4, 7.32, 0.712)
  const { array, tints, n } = set.frame([event], 10)
  const glass = []
  for (let i = 0; i < n; i++) {
    if (Math.floor(tints[4 * i + 3]) !== 0) continue
    const ankle = Matrix.FromArray(array, 16 * i).getTranslation()
    ankle.y = 0.103
    glass.push({ ankle, yaw: 0, landed: true })
  }
  return { ...set, event, glass }
}

it('checks the actual pieces after the bounce, consuming each contact just once across a retake', () => {
  const { engine, game, event, debris, glass } = plates()
  try {
    const player = game.actors[0]
    const first = glass[0],
      last = glass.find((b) => V.Distance(b.ankle, first.ankle) > 0.56)!
    const press = (boot: typeof first, time: number) => debris.press([event], player, boot, time)
    expect(debris.capture()).toBeUndefined()
    expect(press(first, event.at + 0.34)).toBe(0)
    expect(press(first, event.at + 0.57)).toBe(0)
    expect(press({ ...first, landed: false }, 10)).toBe(0)
    player.y = 0.1
    expect(press(first, 10)).toBe(0)
    player.y = 0
    const number = press(first, 10)
    expect(number).toBeGreaterThan(0)
    const afterFirst = debris.capture()!
    const copy = afterFirst.slice()
    expect(afterFirst.byteLength).toBe(32)
    expect(debris.capture()).toBe(afterFirst)
    expect(press(first, 10.1)).toBe(0)
    expect(press(last, 10.22)).toBe(0)
    expect(press(last, 11)).toBe(0)
    expect(debris.capture()).not.toBe(afterFirst)
    expect(afterFirst).toEqual(copy)
    debris.resetFilm(afterFirst)
    expect(press(first, 11)).toBe(0)
    expect(press(last, 11)).toBeGreaterThan(0)
    debris.resetFilm()
    expect(press(first, event.at + 36)).toBe(0)
    expect(press(first, 10)).toBe(number)
    expect(debris.capture()).toEqual(copy)
  } finally {
    engine.dispose()
  }
})

it('consumes inaudible rival landings and does not transmit them through stone or across the range limit', () => {
  const { engine, game, event, debris, glass } = plates()
  try {
    const [listener, rival] = game.actors
    const positions = game.maze.open.flatMap((tile) => {
      const p = center(tile)
      return [-1.72, 0, 1.72].flatMap((x) => [-1.72, 0, 1.72].map((z) => ({ x: p.x + x, z: p.z + z })))
    })
    const foot = glass.find((b) =>
      positions.some(
        (p) => Math.hypot(p.x - b.ankle.x, p.z - b.ankle.z) < 8 && !hasLineOfSight(game.maze, p, b.ankle),
      ),
    )!
    const blocked = positions.find(
      (p) => Math.hypot(p.x - foot.ankle.x, p.z - foot.ankle.z) < 8 && !hasLineOfSight(game.maze, p, foot.ankle),
    )!
    const distant = positions.find(
      (p) => Math.hypot(p.x - foot.ankle.x, p.z - foot.ankle.z) > 8 && hasLineOfSight(game.maze, p, foot.ankle),
    )!
    const close = positions.find(
      (p) => Math.hypot(p.x - foot.ankle.x, p.z - foot.ankle.z) < 7.9 && hasLineOfSight(game.maze, p, foot.ankle),
    )!
    expect(blocked).toBeDefined()
    expect(distant).toBeDefined()
    expect(close).toBeDefined()
    for (const point of [blocked, distant]) {
      debris.resetFilm()
      Object.assign(listener, point)
      expect(debris.press([event], rival, foot, 10)).toBe(0)
      expect(debris.capture()).toBeDefined()
      Object.assign(listener, close)
      expect(debris.press([event], rival, foot, 11)).toBe(0)
      debris.resetFilm()
      expect(debris.press([event], rival, foot, 10)).toBeGreaterThan(0)
    }
  } finally {
    engine.dispose()
  }
})

it('hears one crunch on the recorded 74 jump shot and approach, even before the camera sees the floor', () => {
  const engine = new NullEngine()
  try {
    const scene = new Scene(engine)
    const game = new GameSimulation(74)
    const material = new StandardMaterial('test', scene)
    const lamps: V[] = []
    const lanterns = new Lanterns(lamps)
    const light = { lamps, lanterns, spawn: game.entrance, surface: () => material, cast() {} } as unknown as Lighting
    buildRuins(scene, game.maze, { addIncludedOnlyMesh() {} } as unknown as GlowLayer, 74, light)
    const player = game.actors[0],
      rig = new StickmanRig(player, game.maze)
    const debris = new LampDebris(scene, game)
    let yaw = player.yaw,
      pitch = player.pitch,
      arm = Infinity
    const heard = []
    for (let tick = 1; tick <= 221; tick++) {
      if (tick === 35) {
        yaw -= 619 * 0.0027
        pitch += 39 * 0.0027
      }
      if (tick === 130) {
        yaw += 17 * 0.0027
        pitch -= 92 * 0.0027
      }
      if (tick === 204) {
        yaw -= 251 * 0.0027
        pitch -= 128 * 0.0027
      }
      game.step(
        commandFromKeys(
          {
            f: Number(tick >= 135 && tick < 189),
            r: Number(tick >= 189 && tick < 200),
            yaw,
            pitch,
            held: tick >= 36 && tick < 90,
            pressed: tick === 36,
            release: tick === 90,
            cancel: false,
            jump: tick === 82,
            evade: tick === 139,
          },
          (a) => cameraPose(game.maze, a, arm, STEP),
        ),
      )
      arm = cameraPose(game.maze, player, arm, STEP).distance
      for (const event of game.events) lanterns.strike(event, game.time - (1 - (event.arrival ?? 1)) * STEP)
      rig.step()
      for (const boot of rig.boots) {
        const count = debris.press(lanterns.fallen, player, boot, game.time)
        if (count) heard.push([tick, count])
      }
    }
    expect(lanterns.fallen).toHaveLength(1)
    expect(heard).toEqual([[191, 2]])
  } finally {
    engine.dispose()
  }
})
