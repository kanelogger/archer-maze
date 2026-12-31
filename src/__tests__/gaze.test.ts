import { afterEach, expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera'
import { Texture } from '@babylonjs/core/Materials/Textures/texture'
import { Scene } from '@babylonjs/core/scene'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { CELL, COOLDOWN, MAX_CHARGE, SIZE, STEP, VISION } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { Gaze } from '../scene/Cowl'
import { Lighting } from '../scene/Lighting'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function lane() {
  const game = new GameSimulation(319)
  game.maze.walls.fill(0)
  game.actors.length = 2
  const [player, observer] = game.actors
  Object.assign(observer, { x: 9.5 * CELL, z: 8.5 * CELL, yaw: 0, pitch: 0 })
  Object.assign(player, { x: observer.x - 3, z: observer.z + 9, yaw: Math.PI, pitch: 0 })
  return { game, player, observer }
}

it('tracks visible movement in head space without seeing through masonry or changing the match', () => {
  const { game, player, observer } = lane()
  const look = () => {
    const gaze = new Gaze()
    gaze.update(game.actors, game.maze, 0.8)
    return gaze.data.slice(4, 8)
  }
  const before = structuredClone(game.actors)
  const left = look()
  expect(game.actors).toEqual(before)
  expect(left[0]).toBeLessThan(-3)
  player.x += 6
  expect(look()[0]).toBeGreaterThan(3)
  player.hp = 0
  const idle = look()
  player.hp = player.maxHp
  game.maze.walls[9 * SIZE + 9] = 1
  expect(look()).toEqual(idle)
  game.maze.walls.fill(0)
  player.z = observer.z + VISION + 1
  expect(look()).toEqual(idle)
  player.z = observer.z - 3
  expect(look()).toEqual(idle)
  observer.yaw = Math.PI / 2
  player.x = observer.x + 9
  expect(look()[0]).toBeGreaterThan(3)
  player.z = observer.z + 3
  expect(look()[0]).toBeLessThan(-3)
})

it('follows a turn across the yaw wrap and settles on the shot through release', () => {
  const { game, player, observer } = lane()
  const gaze = new Gaze()
  const tick = (frame: number) => {
    gaze.update(game.actors, game.maze, frame * STEP)
    return gaze.data.slice(4, 8)
  }
  player.hp = 0
  observer.yaw = 2 * Math.PI - 0.022
  const before = tick(0)
  observer.yaw = 0.022
  const turn = tick(1)
  expect(turn[0]).toBeGreaterThan(before[0])
  expect(turn[3]).toBeGreaterThan(before[3])
  // A second draw of the same simulation tick is not another turn.
  expect(tick(1)).toEqual(turn)
  observer.cooldown = COOLDOWN
  expect(tick(2)[2]).toBe(0)
  player.hp = player.maxHp
  observer.yaw = 0
  observer.cooldown = 0
  const settled = tick(60)
  expect(settled[0]).toBeLessThan(-3)
  let previous = settled
  observer.charging = true
  for (let i = 1; i <= 54; i++) {
    observer.charge = Math.min(MAX_CHARGE, i * STEP)
    const next = tick(60 + i)
    expect(next[2]).toBeGreaterThanOrEqual(previous[2])
    expect(Math.abs(next[0] - previous[0])).toBeLessThan(0.48)
    previous = next
  }
  expect(Math.abs(previous[0])).toBeLessThan(1.2)
  expect(previous[2]).toBeGreaterThan(0.96)
  observer.charge = 0
  observer.charging = false
  observer.cooldown = COOLDOWN
  expect(tick(115)[2]).toBeGreaterThan(0.94)
  observer.hp = 0
  expect(tick(116)).toEqual([0, 0, 0, 0])
  observer.hp = observer.maxHp
  observer.cooldown = 0
  expect(tick(117)[0]).toBeLessThan(-3)
})

it('keeps gaze and blink together on the real skin material at the closed frame', () => {
  const engine = new NullEngine()
  try {
    vi.stubGlobal(
      'Path2D',
      class {
        rect() {}
      },
    )
    vi.spyOn(engine, 'createCanvas').mockReturnValue({
      getContext: () => ({ fillRect() {}, fill() {} }),
    } as unknown as ReturnType<NullEngine['createCanvas']>)
    const { game, player } = lane()
    const scene = new Scene(engine)
    new FreeCamera('view', new Vector3(player.x, 1.72, player.z + 3), scene)
    const light = new Lighting(scene, game, new Texture(null, scene))
    const skin = light.surface('skin')
    // The GPU is not required to check the actual per-instance inputs.
    const read = (frame: number) => {
      game.tick = frame
      light.update(game.actors)
      const params = skin.serialize()
      const values = params.vectors4Arrays.glance as number[]
      expect(values).toHaveLength(32)
      expect(values.every(Number.isFinite)).toBe(true)
      return { blink: params.floatsArrays.blink[1], horizontal: values[4] }
    }
    const open = read(106)
    expect(open.blink).toBe(0)
    expect(open.horizontal).toBeLessThan(-3)
    player.x += 6
    const closed = read(113)
    expect(closed.blink).toBe(1)
    expect(closed.horizontal).toBeGreaterThan(3)
    const again = read(123)
    expect(again.blink).toBe(0)
    expect(again.horizontal).toBeGreaterThan(3)
    expect(light.surface('skin')).toBe(skin)
  } finally {
    engine.dispose()
  }
})

it('reacts to a facing flash with the lids first and the iris later, also after seeking',async()=>{
  const {dazzleAt}=await import('../scene/Cowl')
  const {lightning}=await import('../core/Weather')
  const bolt=lightning[0]
  const player={id:0,charge:0,yaw:bolt.yaw}
  const sample=(age:number)=>dazzleAt(player,bolt.time+age)
  expect(sample(-.01)).toBeUndefined()
  expect(sample(.04)).toEqual({blink:0,pupil:0})
  const peak=sample(.134)!
  expect(peak.blink).toBeGreaterThan(.8)
  expect(peak.pupil).toBe(0)
  expect(sample(.48)!.blink).toBe(0)
  expect(sample(.48)!.pupil).toBeGreaterThan(.35)
  expect(sample(2.5)).toBeUndefined()
  expect(sample(.134)).toEqual(peak)
  player.yaw+=Math.PI
  expect(sample(.134)!.blink).toBeLessThan(.3*peak.blink)
})
