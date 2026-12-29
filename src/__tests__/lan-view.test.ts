import { expect, it } from 'vitest'
import { GameSimulation } from '../core/GameSimulation'
import { DuelView } from '../lan/DuelView'
import type { Snapshot } from '../lan/protocol'

function pair() {
  const host = new GameSimulation(12, false, 'archer', [
    { name: '甲', role: 'assassin' },
    { name: '乙', role: 'archer' },
  ])
  const { tick, actors, arrows, crystals, orbs } = host
  const initial: Snapshot = structuredClone({ tick, actors, arrows, crystals, orbs, events: [] })
  const a = new DuelView(12, 0, initial)
  const b = new DuelView(12, 1, initial)
  return { a, b, initial }
}

it('keeps consistent standings and maps a second-seat shot, damage and kill into each local view', () => {
  const { a, b, initial } = pair()
  expect(a.actors[0].name).toBe('甲')
  expect(b.actors[0].name).toBe('乙')
  expect([a.history.role, b.history.role]).toEqual(['assassin', 'archer'])
  expect(a.rankings().map(p => p.name)).toEqual(b.rankings().map(p => p.name))
  const snapshot = structuredClone(initial)
  snapshot.tick = 2
  snapshot.actors[0].hp = 0
  snapshot.actors[1].kills++
  const location = { x: 4, z: 4 }
  snapshot.events = [
    { tick: 1, events: [{ type: 'shot', actor: 1, ...location }] },
    { tick: 2, events: [
      { type: 'hurt', actor: 0, source: 1, ...location },
      { type: 'kill', actor: 0, source: 1, ...location },
    ] },
  ]
  const ticks: number[] = []
  const self = b.actors[0]
  a.receive(snapshot, () => {})
  b.receive(snapshot, () => ticks.push(b.tick))
  expect(ticks).toEqual([1, 2])
  expect(b.actors[0]).toBe(self)
  expect(a.events[1]).toMatchObject({ actor: 0, source: 1 })
  expect(b.events[1]).toMatchObject({ actor: 1, source: 0 })
  expect(a.history.deaths).toHaveLength(1)
  expect(b.history).toMatchObject({ shots: 1, hits: 1, chain: 1 })
  expect(a.rankings()[0].name).toBe('乙')
  expect(b.rankings()[0].name).toBe('乙')
  b.receive(snapshot, () => { throw Error('duplicate tick') })
})

it('keeps projectile owners local and prediction out of authoritative state', () => {
  const { b, initial } = pair()
  const snapshot = structuredClone(initial)
  snapshot.tick = 2
  snapshot.arrows.push({
    id: 300, owner: 1, x: 4, y: 1, z: 5, age: .02, damage: 1, velocity: { x: 1, y: 0, z: 0 },
  })
  b.receive(snapshot, () => {})
  const arrow = b.arrows[0]
  expect(arrow.owner).toBe(0)
  snapshot.tick = 4
  snapshot.arrows[0].x = 5
  b.receive(snapshot, () => {})
  expect(b.arrows[0]).toBe(arrow)
  expect(arrow.x).toBe(5)
  const player = { ...b.actors[0] }
  const pose = { ...player }
  b.preview(pose, { move: { x: 0, z: -1 }, yaw: 2, pitch: .3, draw: false, release: false }, 1)
  expect(pose.z).toBeLessThan(player.z)
  expect(player.z - pose.z).toBeLessThan(.3)
  expect(pose.yaw).toBe(2)
  expect(b.actors[0]).toEqual(player)
  expect(snapshot.arrows[0].owner).toBe(1)
})
