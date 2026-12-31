import { expect, it } from 'vitest'
import { CELL, SIZE } from '../config/balance'
import { GameSimulation } from '../core/GameSimulation'
import { fieldSize, sampleStep, stoneBed, wetnessAt } from '../core/StoneSurface'
import { lightField } from '../scene/CourtyardLight'
import { moonDirection } from '../scene/Sky'
import { WetTracks } from '../scene/WetTracks'

const pixelAt = (x: number, z: number) => Math.floor(z / sampleStep) * fieldSize + Math.floor(x / sampleStep)

it('raises the same puddles sampled by boots and the bilinear ground texture', () => {
  const height = stoneBed()
  let damp = 0, storm = 0
  for (let i = 0; i < height.length; i += 11) {
    const x = (i % fieldSize + .5) * sampleStep
    const z = (Math.floor(i / fieldSize) + .5) * sampleStep
    const u = Math.min(1, Math.max(0, (height[i] / 255 + .32 * .54 - .55) / .32))
    const first = wetnessAt(x, z, .54)
    const last = wetnessAt(x, z, 1)
    expect(first).toBeCloseTo(u * u * (3 - 2 * u), 6)
    expect(wetnessAt(x, z, 0)).toBe(0)
    expect(last).toBeGreaterThanOrEqual(first)
    damp += Number(first > .54)
    storm += Number(last > .54)
  }
  expect(damp).toBeGreaterThan(300)
  expect(storm).toBeGreaterThan(1.5 * damp)
  expect(storm).toBeLessThan(.9 * height.length / 11)
  for (const border of [-1, 0, SIZE * CELL, SIZE * CELL + 1]) {
    expect(Number.isFinite(wetnessAt(border, border, .65))).toBe(true)
  }
})

it('diffuses warm light locally without transmitting it across an unbroken wall', () => {
  const maze = new GameSimulation(42).maze
  maze.walls.fill(1)
  maze.open.length = 0
  for (let i = 2; i <= 16; i++) {
    for (const col of [8, 10, 11, 12, 13, 14]) {
      const index = i * SIZE + col
      maze.walls[index] = 0
      maze.open.push(index)
    }
  }
  const z = 9.5 * CELL
  const lamp = { x: 9 * CELL - .42, y: 2.4, z }
  const field = lightField(maze, [lamp], moonDirection(0))
  const narrow = 4 * pixelAt(8.5 * CELL, z)
  const near = 4 * pixelAt(9 * CELL - .5, z)
  const beyond = 4 * pixelAt(10 * CELL + .5, z)
  const open = 4 * pixelAt(12.5 * CELL, z)
  expect(field[near + 2]).toBeGreaterThan(70)
  expect(field[beyond + 2]).toBe(0)
  expect(field[open]).toBeGreaterThan(field[narrow])
  expect(field[near + 3]).toBe(stoneBed()[near / 4])
})

it('leaves distinct boot and arrow disturbances with bounded capacity and match time', () => {
  const { actors, maze } = new GameSimulation(42)
  const player = actors[0]
  Object.assign(player, { x: 56.25, z: 25.8 })
  const marks = new WetTracks(maze)
  marks.step(0, .54, player, 0, player, 0, 1, -1)
  marks.step(.04, .54, player, 0, player, 0, 1, -1)
  expect(marks.pack(.13, player)).toBe(1)
  expect(marks.sites.slice(0, 4)).toEqual([player.x, player.z + .045, 0, 1])
  expect(marks.state[0]).toBe(.13)
  expect(marks.state[2]).toBeGreaterThan(.76)
  expect(marks.state[3]).toBe(-1)
  marks.strike(.2, .54, player, 1.1)
  expect(marks.pack(.3, player)).toBe(2)
  expect(marks.state[3]).toBe(0)
  expect(marks.pack(.3, player)).toBe(2)
  expect(marks.pack(1.7, player)).toBe(1)
  expect(marks.pack(7, player)).toBe(0)
  for (let i = 0; i < 150; i++) marks.strike(10, .76, player, 1)
  expect(marks.pack(10.1, player)).toBe(16)
  expect(marks.pack(10.1, { x: 0, z: 0 })).toBe(0)
  expect(marks.pack(11.5, player)).toBe(0)
})

it('keeps the rival’s hidden steps out of the contact list and resets a dry sole after resurrection', () => {
  const { actors, maze } = new GameSimulation(42)
  const player = actors[0]
  const rival = { x: 56.25, z: 25.8 }
  Object.assign(player, { x: rival.x, z: rival.z + 2 * CELL })
  const marks = new WetTracks(maze)
  maze.walls.fill(0)
  maze.walls[(Math.floor(rival.z / CELL) + 1) * SIZE + Math.floor(rival.x / CELL)] = 1
  marks.step(.2, .54, player, 1, rival, 0, 1, 1)
  expect(marks.pack(.22, player)).toBe(0)
  maze.walls.fill(0)
  marks.reset(1)
  marks.step(.4, 0, player, 1, rival, 0, 1, 1)
  expect(marks.pack(.5, player)).toBe(0)
  marks.step(.6, .6, player, 1, rival, 0, 1, 1)
  expect(marks.pack(.7, player)).toBe(1)
})

it('distinguishes the open hemisphere from the sheltered face of the same stone', () => {
  const maze=new GameSimulation(3).maze
  maze.walls.fill(1)
  for (let i=3;i<17;i++)for(let j=8;j<17;j++)maze.walls[i*SIZE+j]=0
  const directions=new Uint8Array(fieldSize*fieldSize*4)
  lightField(maze,[],moonDirection(0),directions)
  const edge=4*pixelAt(CELL*8+.38,CELL*9.5)
  expect(directions[edge]).toBeGreaterThan(directions[edge+2]+90)
  expect(Math.abs(directions[edge+1]-directions[edge+3])).toBeLessThan(2)
  const sealed=4*pixelAt(CELL*7.5,CELL*9.5)
  expect(directions.slice(sealed,sealed+4).every(v=>v===0)).toBe(true)
})
