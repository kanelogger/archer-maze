import { expect, it, vi } from 'vitest'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine'
import { Scene } from '@babylonjs/core/scene'
import { center } from '../core/maze'
import { ASSASSIN_RANGE, MAX_CHARGE, STEP } from '../config/balance'
import { aim } from '../core/collision'
import { applyPower, createActor, die } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { crossingRadius, evaluateDrill, prepareDrill } from '../core/Drills'
import { Reel } from '../core/Reel'
import { MatchHistory } from '../core/MatchHistory'
import { distance } from '../core/math'
import { statsFor } from '../core/progression'
import { ShoulderCamera } from '../scene/ShoulderCamera'
import {
  BellLesson,
  bellNotice,
  buffMarkup,
  clearStandingsUntil,
  clippedOpponent,
  combatTip,
  CrossingGuide,
  crossingTarget,
  DragHint,
  finishGap,
  healthMarkup,
  killMarkup,
  layoutPlates,
  levelNoticeText,
  markBearing,
  nearHead,
  meleeHighlights,
  playerSilhouette,
  rangeHint,
  rangeWarning,
  StandingsDock,
  stepReadout,
} from '../ui/HudOverlay'
import { stepCooldown } from '../core/Footing'
import { cameraPose } from '../core/cameraPose'
import type { Arrow, GameEvent } from '../core/types'
import { paths } from '../ui/icons'
import { recap } from '../ui/Recap'

it('shows hearts when they fit and an exact health count for long rows or small screens', () => {
  const wide = healthMarkup(3, 8, 1280)
  expect(wide.match(/<svg/g)).toHaveLength(8)
  expect(wide.match(/class="filled"/g)).toHaveLength(3)
  expect(healthMarkup(3, 8, 390)).toContain('3 / 8')
  expect(healthMarkup(6, 6, 390).match(/<svg/g)).toHaveLength(6)
  const high = healthMarkup(81, 105, 1920)
  expect(high.match(/<svg/g)).toHaveLength(1)
  expect(high).toContain('81 / 105')
})

it('encourages a longer draw only during the lantern handoff, preserving the actual sight result', () => {
  const { plan, seed, role, recording } = prepareDrill('lantern')
  const cursor = recording.branch(seed, role, plan.first)
  while (cursor.advance()) {}
  const game = cursor.game
  const p = game.actors[0]
  const sight = game.sight(p, p.charge, cameraPose(game.maze, p, cursor.arm, 0))
  expect(sight.outOfRange).toBe(true)
  expect(rangeWarning(p, sight, 'lantern')).toBe('继续蓄力')
  expect(rangeWarning(p, sight)).toBe('射程不足')
  expect(rangeWarning(p, sight, 'vault')).toBe('射程不足')
  expect(rangeWarning({ ...p, charge: MAX_CHARGE }, sight, 'lantern')).toBe('射程不足')
  expect(rangeWarning(p, { ...sight, blocked: true }, 'lantern')).toBe('')
  expect(rangeWarning(p, { ...sight, outOfRange: false }, 'lantern')).toBe('')
  expect(rangeWarning({ ...p, charging: false }, sight, 'lantern')).toBe('')
  expect(sight.outOfRange).toBe(true)
})

it('points to the actual claw, then the handoff position, through a full crossing', () => {
  const { plan: { source, first, last } } = prepareDrill('crossing')
  const handoff = source.get(first)
  const start = { ...handoff.actors[0] }
  const guide = new CrossingGuide(start, handoff.orbs)
  const orb = guide.bearing(start, handoff.orbs)!
  expect(orb.angle).toBe(-91)
  expect(orb.right).toBe(false)
  expect(orb.range).toBeCloseTo(4.5, 2)
  // Losing the contested orb must not silently point at a distant copy.
  const far = handoff.orbs.filter(o => distance(start, o) > 8)
  expect(guide.bearing(start, far)).toBeUndefined()
  const landed = source.get(first + 20)
  Object.assign(start, landed.actors[0])
  expect(start.claw).toBe(true)
  const back = guide.bearing(start, landed.orbs)!
  expect(back.range).toBeCloseTo(5.6)
  expect(back.right).toBe(true)
  expect(back.angle).toBe(90)
  start.yaw += Math.PI
  expect(guide.bearing(start, [])).toMatchObject({ right: false, angle: -90 })
  expect(guide.bearing(source.get(last).actors[0], [])).toBeUndefined()
})

it('holds the last edge through a small bearing change and retires the marker at the return radius', () => {
  const p = createActor(0, '你', { x: 12, z: 18 }, Math.PI / 2)
  const guide = new CrossingGuide(p, [])
  p.claw = true
  p.z += crossingRadius + .02
  expect(guide.bearing(p, [])?.right).toBe(true)
  p.yaw = Math.PI + .02
  expect(guide.bearing(p, [])?.right).toBe(true)
  p.z -= .04
  expect(guide.bearing(p, [])).toBeUndefined()
  p.z -= 5
  p.hp = 0
  expect(guide.bearing(p, [])).toBeUndefined()
})

it('can put away the direction marker after a walk home without awarding the airborne return', () => {
  const { seed, role, recording, plan: { first, last } } = prepareDrill('crossing')
  const cursor = recording.branch(seed, role, first)
  while (cursor.advance()) {}
  const { game } = cursor
  const player = game.actors[0], origin = { ...player }
  const guide = new CrossingGuide(player, game.orbs)
  const reel = new Reel()
  reel.record(game)
  for (let t = first + 1; t <= last; t++) {
    const outbound = t === first + 1
    const walk = player.claw && player.z > origin.z + .3
    game.step({
      move: { x: 0, z: outbound ? 1 : walk ? -1 : 0 }, yaw: player.yaw, pitch: player.pitch,
      draw: false, release: false, evade: outbound,
    })
    reel.record(game)
  }
  expect(player.claw).toBe(true)
  expect(distance(player, origin)).toBeLessThan(crossingRadius)
  expect(guide.bearing(player, game.orbs)).toBeUndefined()
  expect(evaluateDrill('crossing', reel, first).completed).toBe(false)
})

it('fills the flash step ring clockwise through the whole cooldown with a matching spoken value', () => {
  expect(stepReadout(0, true)).toEqual({ fill: 1, seconds: '', label: 'Q 闪步就绪' })
  expect(stepReadout(0, false)).toEqual({ fill: 1, seconds: '', label: 'Q 闪步暂不可用' })
  expect(stepReadout(stepCooldown, false).fill).toBe(0)
  let previous = -1
  for (let frame = 0; frame < Math.round(stepCooldown / STEP); frame++) {
    const remaining = stepCooldown - frame * STEP
    const state = stepReadout(remaining, false)
    expect(state.fill).toBeGreaterThan(previous)
    expect(state.fill).toBeLessThan(1)
    expect(state.seconds).toBe((Math.ceil((remaining - 1e-9) * 10) / 10).toFixed(1))
    expect(state.label).toBe('Q 闪步冷却 ' + state.seconds + ' 秒')
    previous = state.fill
  }
})

it('merges a volley into one bell notice, even if a local shot is caught too', () => {
  const messages: Parameters<typeof bellNotice>[0] = []
  const peal: GameEvent = { type: 'chime', actor: 0, x: 1, z: 2, plaza: 1, value: 3 }
  const contact = (id: number, actor: number, source: number, plaza = 1) => {
    const flight: Arrow = { id, x: 1, y: 2, z: 3, velocity: { x: 0, y: 0, z: 5 }, owner: actor, damage: 1, age: .4 }
    bellNotice(messages, { type: 'shatter', actor, source, plaza, flight, x: 1, z: 2 }, 4.2)
  }
  bellNotice(messages, peal, 3)
  bellNotice(messages, peal, 3)
  expect(messages.map(m => m.text)).toEqual(['双塔鸣钟 · 广场水晶 ×3'])
  contact(12, 4, 5)
  expect(messages[0].text).toContain('广场水晶')
  contact(13, 1, 0)
  contact(13, 1, 0)
  expect(messages.map(m => m.text)).toEqual(['双塔 · 震断来箭'])
  contact(14, 2, 0)
  contact(15, 0, 0)
  expect(messages.map(m => m.text)).toEqual(['双塔 · 震断来箭 ×2 · 你的箭也断了'])
  contact(16, 0, 3, 0)
  expect(messages.at(-1)?.text).toBe('钟楼 · 你的箭被钟声震断')
  expect(messages).toHaveLength(2)
})

it('waits until the archer can read a wave lesson and only teaches it once per round', () => {
  const p = createActor(0, '你', { x: 0, z: 0 }, 0)
  const lesson = new BellLesson()
  expect(lesson.read(p, 4, false)).toBe('')
  lesson.broken(4)
  expect(lesson.read(p, 5, false)).toBe('')
  p.cooldown = .17
  expect(lesson.read(p, 6, false)).toBe('')
  p.cooldown = 0
  expect(lesson.read(p, 6.2, false)).toContain('跳到最高点')
  p.charging = true
  expect(lesson.read(p, 6.3, false)).toBe('')
  p.charging = false
  expect(lesson.read(p, 10.2, true)).toBe('')
  for (let i = 0; i < 180; i++) expect(lesson.read(p, 12 + i * STEP, false)).toContain('等钟波散开')
  for (let i = 180; i < 200; i++) lesson.read(p, 12 + i * STEP, false)
  lesson.broken(17)
  expect(lesson.read(p, 19, false)).toBe('')
  const untouched = new BellLesson()
  untouched.broken(20)
  p.role = 'assassin'
  expect(untouched.read(p, 22, false)).toBe('')
})

it('only retires the fallback hint after a real turn and reopens it after losing pointer lock', () => {
  const p = createActor(0, '你', { x: 0, z: 0 }, 0)
  const hint = new DragHint()
  expect(hint.visible(p, false, 0)).toBe(false)
  expect(hint.visible(p, true, 1)).toBe(true)
  p.deaths++
  p.yaw += Math.PI
  expect(hint.visible(p, true, 5)).toBe(true)
  p.yaw -= 2 * Math.PI
  expect(hint.visible(p, true, 15)).toBe(true)
  expect(hint.until).toBe(Infinity)
  p.pitch += .15
  expect(hint.visible(p, true, 16)).toBe(true)
  expect(hint.visible(p, true, 16.4)).toBe(true)
  expect(hint.visible(p, true, 18)).toBe(false)
  expect(hint.visible(p, true, 18, true)).toBe(true)
  expect(hint.visible(p, true, 18, false)).toBe(false)
  p.hp = 0
  expect(hint.visible(p, true, 18, true)).toBe(false)
  p.hp = p.maxHp
  expect(hint.visible(p, false, 18, true)).toBe(false)
  expect(hint.visible(p, false, 19)).toBe(false)
  expect(hint.visible(p, true, 20)).toBe(true)
})

it('displays growth as a stack count alongside active timers and removes it on death', () => {
  const player = createActor(0, '你', { x: 0, z: 0 }, 0)
  applyPower(player, 'growth')
  expect(buffMarkup(player)).toContain('×1')
  for (let i = 0; i < 26; i++) applyPower(player, 'growth')
  applyPower(player, 'speed')
  const markup = buffMarkup(player)
  expect(markup).toContain('×27')
  expect(markup).not.toContain('growth-time')
  expect(markup).toContain('speed-time')
  die(player, 1)
  expect(buffMarkup(player)).toBe('')
})

type Box = { left: number; top: number; right: number; bottom: number }

function overlaps(a: Box, b: Box) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

it('opens the board over a crossing opponent, holds briefly then restores it', () => {
  const board = { left: 811, right: 937, top: 159, bottom: 297 }
  const body = { left: 765, right: 843, top: 253, bottom: 346 }
  const time = clearStandingsUntil(board, [body], 1, 0)
  expect(time).toBeGreaterThan(1)
  const edge = { ...body, right: 804 }
  const held = clearStandingsUntil(board, [edge], 1.2, time)
  expect(held).toBeGreaterThan(time)
  expect(clearStandingsUntil(board, [], 1.26, held)).toBeGreaterThan(1.26)
  expect(clearStandingsUntil(board, [edge], 1.6, held)).toBeLessThan(1.6)
  expect(clearStandingsUntil(undefined, [body], 1.2, time)).toBe(0)
  expect(clearStandingsUntil(board, [{ ...body, top: 310 }], 1, 0)).toBe(0)
})

// Reproduce the right-edge crossing in docs/clear-board.webp. The old rows
// 6–8 were drawn over the archer's head even after fading the background.
const board = { left: 1637, right: 1895, top: 321, bottom: 607 }
const face = { left: 1580, right: 1738, top: 474, bottom: 650 }
const runner = { ...face, bottom: 758 }
const floor = 1055

it('moves all eight rows as a unit after a sustained crossing and releases the old nameplate space', () => {
  const dock = new StandingsDock()
  const radar = { left: board.left, right: board.right, top: 25, bottom: 310 }
  const aim = { left: 900, right: 1020, top: 480, bottom: 600 }
  const avoid = [runner, radar, aim]
  const crossing = (time: number) => dock.place(board, floor, [face], avoid, time)!
  expect(crossing(1)).toMatchObject({ drop: 0, clear: true })
  expect(crossing(1.06).drop).toBe(0)
  const low = crossing(1.1)
  expect(low.bounds).toEqual({ ...board, top: 769, bottom: floor })
  expect(low.clear).toBe(false)
  expect(avoid.every((r) => !overlaps(low.bounds, r))).toBe(true)
  const anchor = { id: 1, x: 1660, y: 474, range: 6 }
  const tag = layoutPlates([anchor], 1920, 1080, [radar, low.bounds]).get(1)!
  expect(tag.left).toBeLessThan(anchor.x)
  expect(tag.right).toBeGreaterThan(anchor.x)
  expect(overlaps(tag, board)).toBe(true)
  expect(dock.place(board, floor, [], [], 1.29)).toEqual(low)
  expect(dock.place(board, floor, [], [], 1.36)).toEqual({ bounds: board, drop: 0, clear: false })
  expect(dock.active).toBe(false)
})

it('reserves the step meter even when no opponent is crossing the standings', () => {
  const dock = new StandingsDock()
  const meter = { left: 1805, right: 1895, top: 936, bottom: 1055 }
  dock.place(board, board.bottom - 1, [], [], 0)
  expect(dock.compact).toBe(true)
  dock.place(board, meter.top - 10, [], [meter], 1)
  expect(dock.compact).toBe(false)
  const head = { ...face, bottom: 540 }
  dock.place(board, meter.top - 10, [head], [meter], 2)
  const low = dock.place(board, meter.top - 10, [head], [meter], 2.1)!
  expect(low.drop).toBeGreaterThan(0)
  expect(low.bounds.bottom).toBe(meter.top - 10)
})

it('fades without relocation for short glances or a near miss at the panel edge', () => {
  const dock = new StandingsDock()
  const edge = { ...face, right: board.left - 4 }
  for (const t of [1, 1.14, 1.28]) {
    expect(dock.place(board, floor, [face], [], t)?.drop).toBe(0)
    expect(dock.place(board, floor, [edge], [], t + 0.07)).toMatchObject({ drop: 0, clear: true })
  }
})

it('yields the lower slot to a second opponent immediately and waits before moving back', () => {
  const dock = new StandingsDock()
  const place = (time: number, obstacles: Box[]) => dock.place(board, floor, [face], obstacles, time)!
  place(0, [runner])
  const low = place(0.1, [runner])
  expect(low.drop).toBeGreaterThan(0)
  // Keep the chosen slot through a few pixels of stride motion.
  expect(place(0.15, [{ ...runner, bottom: low.bounds.top - 3 }])).toEqual(low)
  const other = { left: 1700, right: 1920, top: 850, bottom: 1080 }
  expect(place(0.2, [runner, other])).toEqual({ bounds: board, drop: 0, clear: true })
  expect(place(0.45, [runner]).drop).toBe(0)
  expect(place(0.54, [runner]).drop).toBe(0)
  expect(place(0.64, [runner])).toEqual(low)
})

it('keeps the transparent fallback with too little clearance, tall archers or occupied HUD space', () => {
  const dock = new StandingsDock()
  for (const t of [0, 0.2, 0.4]) {
    const tall = { ...runner, bottom: 840 }
    expect(dock.place(board, floor, [face], [tall], t)).toMatchObject({ drop: 0, clear: true })
    expect(dock.place(board, 670, [face], [], t)).toMatchObject({ drop: 0, clear: true })
  }
  const small = { left: 646, right: 792, top: 184, bottom: 352 }
  const head = { left: 595, right: 709, top: 220, bottom: 294 }
  const notice = { left: 390, right: 653, top: 320, bottom: 346 }
  for (const t of [1, 1.2]) {
    expect(dock.place(small, 472, [head], [notice], t)).toMatchObject({ drop: 0, clear: true })
  }
})

it('recomputes the bottom margin on resize and resets when the map is expanded', () => {
  const dock = new StandingsDock()
  dock.place(board, floor, [face], [], 0)
  expect(dock.place(board, floor, [face], [], 0.12)?.drop).toBeGreaterThan(0)
  const compact = { left: 1156, right: 1348, top: 240.5, bottom: 456.75 }
  const head = { left: 1110, right: 1197, top: 328, bottom: 436 }
  const resized = dock.place(compact, 750, [head], [], 0.14)!
  expect(resized.bounds.bottom).toBeLessThanOrEqual(750)
  expect(resized.bounds.bottom).toBeGreaterThan(749)
  expect(resized.bounds.left).toBe(compact.left)
  expect(dock.place(undefined, 750, [head], [], 0.16)).toBeUndefined()
  expect(dock.active).toBe(false)
  expect(dock.place(compact, 750, [head], [], 0.2)?.drop).toBe(0)
})

it('keeps the short-range warning off the centre target, adjacent heads and the bow', () => {
  const avoid = [
    { left: 916, right: 986, top: 520, bottom: 665 },
    { left: 1032, right: 1126, top: 522, bottom: 680 },
    { left: 740, right: 913, top: 499, bottom: 830 },
  ]
  const size = { width: 86, height: 24 }
  const first = rangeHint(1920, 1080, size, avoid)!
  expect(first).toBeDefined()
  expect(avoid.some((box) => overlaps(first, box))).toBe(false)
  expect(rangeHint(1920, 1080, size, avoid.slice(1), first.index)?.index).toBe(first.index)
  expect(rangeHint(1920, 1080, size, [], -1)?.index).toBe(0)
})

it('keeps the range warning inside short desktop views even in a crowd', () => {
  const location = rangeHint(800, 450, { width: 88, height: 25 }, [
    { left: 240, right: 525, top: 190, bottom: 430 },
  ])!
  expect(location.left).toBeGreaterThan(0)
  expect(location.right).toBeLessThan(800)
  expect(location.top).toBeGreaterThan(0)
  expect(location.bottom).toBeLessThan(450)
})

it.each([
  [1920, 1080],
  [1240, 805],
  [900, 540],
])('separates a seven-archer skirmish at %i×%i', (w, h) => {
  // Several heads overlap in projection while the centre pair straddle the reticle.
  const anchors = [0.212, 0.232, 0.42, 0.48, 0.508, 0.63, 0.64].map((u, id) => ({
    id,
    x: u * w,
    y: (0.52 + (id % 3) * 0.012) * h,
    range: id + 3,
  }))
  const reserve = { left: 0.42 * w, right: 0.58 * w, top: 0.2 * h, bottom: 0.28 * h }
  const plates = layoutPlates(anchors, w, h, [reserve])
  expect(plates.size).toBe(7)
  const blocked: Box[] = [
    reserve,
    { left: w / 2 - 30, right: w / 2 + 30, top: h / 2 - 30, bottom: h / 2 + 44 },
  ]
  for (const [id, box] of plates) {
    expect(box.left).toBeGreaterThan(0)
    expect(box.top).toBeGreaterThan(0)
    expect(box.right).toBeLessThan(w)
    expect(box.bottom).toBeLessThan(anchors[id].y)
    expect(blocked.every((r) => !overlaps(box, r))).toBe(true)
    blocked.push(box)
  }
})

it('keeps labels on screen and culls a label with no room above the head', () => {
  const points = [
    { id: 1, x: 1, y: 140, range: 2 },
    { id: 2, x: 1919, y: 682, range: 7 },
    { id: 3, x: 430, y: 7, range: 1 },
    { id: 4, x: -12, y: 70, range: 3 },
  ]
  const plates = layoutPlates(points, 1920, 1080)
  expect(plates.size).toBe(2)
  expect(plates.get(1)!.left).toBeGreaterThan(0)
  expect(plates.get(2)!.right).toBeLessThan(1920)
})

it('prioritizes the closer target and scales down distant labels without using rank order', () => {
  const stack = [2, 11, 21].map((range, id) => ({ id, x: 560, y: 680, range }))
  const plates = layoutPlates(stack, 1920, 1080)
  expect(plates.size).toBe(3)
  expect(plates).toEqual(layoutPlates([...stack].reverse(), 1920, 1080))
  expect(plates.get(0)!.font).toBeGreaterThan(plates.get(2)!.font)
  expect(plates.get(0)!.bottom).toBeGreaterThan(plates.get(2)!.bottom)
})

it('keeps all seven labels off the local hood and shoulders in a crowded plaza', () => {
  const player = createActor(0, '你', { x: 15, z: 15 }, 0)
  const keepOut = playerSilhouette(player, (p) => ({ x: 733, y: 995 - p.y * 270 }), 3.16, 1080)
  expect(keepOut.length).toBe(2)
  const anchors = [
    [467, 552],
    [512, 561],
    [583, 551],
    [645, 555],
    [755, 568],
    [769, 581],
    [1089, 532],
  ].map(([x, y], i) => ({ id: i + 1, x, y, range: 4 + i }))
  const plates = layoutPlates(anchors, 1920, 1080, keepOut)
  expect(plates.size).toBe(7)
  expect([...plates.values()].some((p) => p.stem > 0)).toBe(true)
  for (const box of plates.values()) {
    expect(keepOut.every((r) => !overlaps(box, r))).toBe(true)
    expect(box.stem).toBeLessThanOrEqual(2.35 * box.font)
    const radians = (box.tilt * Math.PI) / 180
    for (let d = 1; d <= box.stem; d++) {
      const x = box.left + box.pin - Math.sin(radians) * d
      const y = box.bottom + Math.cos(radians) * d
      for (const r of [...keepOut, ...plates.values()]) {
        expect(x <= r.left || x >= r.right || y <= r.top || y >= r.bottom).toBe(true)
      }
    }
  }
})

it('releases the hood reservation when in first person, off screen or spectating', () => {
  const player = createActor(0, '你', { x: 20, z: 20 }, 0)
  const project = () => ({ x: 515, y: 334 })
  player.scale = 1.5
  expect(playerSilhouette(player, project, 0.56, 900)).toEqual([])
  expect(playerSilhouette(player, () => null, 4, 900)).toEqual([])
  player.hp = 0
  expect(playerSilhouette(player, project, 4, 900)).toEqual([])
})

// The controlled rear crossing from docs/near-sight.webp. The pursuer's
// head anchor is off-screen but their shoulder fills the central view.
it.each([
  [1920, 1080, 18],
  [1366, 768, 14.0544],
  [1024, 576, 13],
  [800, 480, 12],
])('points the distant plate to the sight window only during a close rear crossing at %i×%i', (w, h, em) => {
  vi.stubGlobal('innerWidth', w)
  vi.stubGlobal('innerHeight', h)
  const engine = new NullEngine({
    renderWidth: w,
    renderHeight: h,
    textureSize: 128,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  })
  try {
    const game = new GameSimulation(3172742380)
    game.actors.length = 3
    const [player, rear, target] = game.actors
    Object.assign(player, { x: 38.25, z: 74.25, yaw: 0, pitch: -0.085, charging: true, charge: MAX_CHARGE })
    Object.assign(rear, statsFor(110), { x: 39.11, z: 71.85 })
    Object.assign(target, { x: 39.11, z: 78.75 })
    const view = new ShoulderCamera(new Scene(engine), game.maze)
    view.update(player, 0)
    for (let i = 0; i < 75; i++) view.update(player, STEP)
    view.present(player)
    view.camera.getViewMatrix(true)
    view.camera.getProjectionMatrix(true)
    const shot = aim(game.maze, player, game.actors, player.charge, view.camera.position)
    const panels = playerSilhouette(player, view.project, view.distance, h)
    const head = view.project({ x: target.x, y: target.height + 0.13, z: target.z })!
    const points = [{ ...head, id: target.id, range: distance(player, target) }]
    const before = layoutPlates(points, w, h, panels).get(target.id)!
    expect(before.left).toBeLessThan(w / 2)
    expect(before.right).toBeGreaterThan(w / 2)
    const focus = (previous?: number) =>
      crossingTarget(game, points, shot, view.project, view.distance, h, previous)
    const id = focus()
    expect(id).toBe(target.id)
    const sight = { id: id!, svgWidth: 4.2 * em, flashing: false }
    const plate = layoutPlates(points, w, h, panels, sight).get(target.id)!
    expect(plate.through).toBe(true)
    expect(plate.left).toBeGreaterThan(before.right)
    expect(plate.right).toBeLessThan(w)
    const tilt = (plate.tilt * Math.PI) / 180
    const x = plate.left + plate.pin - w / 2,
      y = plate.bottom - h / 2
    // The extended direction goes through the optical centre. The actual
    // stroke stops outside the charge ring, including its arrowhead.
    expect(Math.abs(x * Math.cos(tilt) + y * Math.sin(tilt))).toBeLessThan(2)
    const radius = (stem: number) => {
      const length = stem + 0.24 * plate.font
      return Math.hypot(x - length * Math.sin(tilt), y + length * Math.cos(tilt))
    }
    const tip = radius(plate.stem)
    const gap = tip - (sight.svgWidth * (24 + 2.5 / 2)) / 60
    expect(gap).toBeGreaterThanOrEqual(7)
    expect(gap).toBeLessThan(8.1)
    if (w === 1920) expect(tip).toBeLessThan(40)
    const pulse = layoutPlates(points, w, h, panels, { ...sight, flashing: true }).get(target.id)!
    expect(pulse.left).toBe(plate.left)
    expect(pulse.tilt).toBe(plate.tilt)
    const hitRadius = (sight.svgWidth * 1.92 * (Math.hypot(13, 13) + 3.8 / 2)) / 60
    expect(radius(pulse.stem) - hitRadius).toBeGreaterThanOrEqual(7)
    expect(crossingTarget(game, [], shot, view.project, view.distance, h, id)).toBeUndefined()
    expect(crossingTarget(game, points, shot, () => null, view.distance, h, id)).toBeUndefined()
    expect(crossingTarget(game, points, shot, view.project, 0, h, id)).toBeUndefined()
    expect(
      crossingTarget(game, points, { ...shot, blocked: true }, view.project, view.distance, h),
    ).toBeUndefined()
    rear.x += 0.77 * rear.radius
    expect(focus()).toBeUndefined()
    expect(focus(id)).toBe(id)
    rear.x += rear.radius
    expect(focus(id)).toBeUndefined()
    rear.x = target.x
    rear.z = 76.35
    expect(focus(id)).toBeUndefined()
    expect(layoutPlates(points, w, h, panels).get(target.id)).toEqual(before)
  } finally {
    engine.dispose()
    vi.unstubAllGlobals()
  }
})

it('keeps the sight leader off other archers and restores ordinary layout if both sides are busy', () => {
  const points = [{ id: 1, x: 960, y: 467, range: 4.58 }]
  const neighbour = { id: 2, x: 1133, y: 446, range: 5 }
  const sight = { id: 1, svgWidth: 75.6, flashing: false }
  const relocated = layoutPlates([...points, neighbour], 1920, 1080, [], sight)
  expect(relocated.get(1)?.through).toBe(true)
  expect(relocated.get(1)!.right).toBeLessThan(960)
  expect(relocated.get(2)?.through).toBeUndefined()
  const panels = [
    { left: 765, right: 801, top: 430, bottom: 493 },
    { left: 1040, right: 1070, top: 490, bottom: 535 },
  ]
  const normal = layoutPlates(points, 1920, 1080, panels)
  expect(layoutPlates(points, 1920, 1080, panels, sight)).toEqual(normal)
})

it('shows assassin level-up speed notice and shares meleeTargets for crosshair highlight', () => {
  expect(levelNoticeText(3, 'archer')).toBe('升级！ Lv.3 · 生命回满')
  expect(levelNoticeText(3, 'assassin')).toBe('升级！ Lv.3 · 生命回满 · 移速提升')

  const game = new GameSimulation(3172742380, false, 'assassin')
  const [player, enemy] = game.actors
  game.actors.length = 2
  Object.assign(player, center(game.maze.plazas[0]), { yaw: 0, invulnerable: 0 })
  enemy.invulnerable = 0
  enemy.x = player.x
  enemy.z = player.z + 2.2
  expect(meleeHighlights(game, player)).toEqual([enemy])

  enemy.z = player.z + 3.5
  expect(meleeHighlights(game, player)).toEqual([enemy])
  enemy.invulnerable = 1
  expect(meleeHighlights(game, player)).toEqual([])
  enemy.invulnerable = 0
  enemy.z = player.z + ASSASSIN_RANGE + 0.01
  expect(meleeHighlights(game, player)).toEqual([])

  enemy.z = player.z - 1.0
  expect(meleeHighlights(game, player)).toEqual([])

  enemy.z = player.z + 1.5
  player.role = 'archer'
  expect(meleeHighlights(game, player)).toEqual([])
})

it('formats recap accuracy separately for assassin cleave and archer bow shots', () => {
  const game = new GameSimulation(1, false, 'assassin')
  const ranks = game.rankings()
  const assassinHistory = new MatchHistory(8)
  assassinHistory.setRole('assassin')
  expect(recap(assassinHistory, ranks)).toContain('—')
  expect(recap(assassinHistory, ranks)).toContain('0 / 0 刀 · 命中 0 人次')

  assassinHistory.slashes = 2
  assassinHistory.hits = 1
  assassinHistory.hitTargets = 2
  const assassinMarkup = recap(assassinHistory, ranks)
  expect(assassinMarkup).toContain('50%')
  expect(assassinMarkup).toContain('1 / 2 刀 · 命中 2 人次')

  const archerHistory = new MatchHistory(8)
  archerHistory.shots = 4
  archerHistory.hits = 3
  const archerMarkup = recap(archerHistory, ranks)
  expect(archerMarkup).toContain('75%')
  expect(archerMarkup).toContain('3 / 4 箭')
})

it('uses arrow icon for archer kills and dagger icon for assassin kills in finisher banner and kill feed', () => {
  const archerPlayer = createActor(0, '你', { x: 0, z: 0 }, 0, 'archer')
  const assassinPlayer = createActor(0, '你', { x: 0, z: 0 }, 0, 'assassin')
  const archerEnemy = createActor(1, '影羽', { x: 2, z: 0 }, 0, 'archer')
  const assassinEnemy = createActor(2, '夜刃', { x: 3, z: 0 }, 0, 'assassin')

  const archerKill = killMarkup(archerPlayer, assassinEnemy)
  expect(archerKill.finisher).toContain('class="finisher"')
  expect(archerKill.finisher).toContain(paths.arrow)
  expect(archerKill.finisher).not.toContain(paths.dagger)
  expect(archerKill.finisher).toContain('击败 夜刃')
  expect(archerKill.feed).toContain(paths.arrow)
  expect(archerKill.feed).not.toContain(paths.dagger)
  expect(archerKill.feed).toContain('<strong>你</strong>')

  const assassinKill = killMarkup(assassinPlayer, archerEnemy)
  expect(assassinKill.finisher).toContain('class="finisher"')
  expect(assassinKill.finisher).toContain(paths.dagger)
  expect(assassinKill.finisher).not.toContain(paths.arrow)
  expect(assassinKill.finisher).toContain('击败 影羽')
  expect(assassinKill.feed).toContain(paths.dagger)
  expect(assassinKill.feed).not.toContain(paths.arrow)
  expect(assassinKill.feed).toContain('<strong>你</strong>')

  const aiArcherKill = killMarkup(archerEnemy, assassinPlayer)
  expect(aiArcherKill.feed).toContain(paths.arrow)
  expect(aiArcherKill.feed).not.toContain(paths.dagger)

  const aiAssassinKill = killMarkup(assassinEnemy, archerPlayer)
  expect(aiAssassinKill.feed).toContain(paths.dagger)
  expect(aiAssassinKill.feed).not.toContain(paths.arrow)
  expect(aiAssassinKill.feed).toContain('夜刃')
  expect(aiAssassinKill.feed).toContain('<strong>你</strong>')
})

it('coaches the first attack and reports actual full draw damage even after a kill', () => {
  const p = createActor(0, '你', { x: 0, z: 0 }, 0)
  expect(combatTip(p, 5, false)).toContain('蓄力')
  expect(combatTip(p, 5, true)).toBe('')
  Object.assign(p, { charging: true, charge: MAX_CHARGE, kills: 1 })
  expect(combatTip(p, 40, true)).toContain('2 ♥')
  applyPower(p, 'claw')
  expect(combatTip(p, 40, true)).toContain('3 ♥')
  Object.assign(p, { role: 'assassin', charging: false, kills: 0 })
  expect(combatTip(p, 5, false)).toContain('连砍')
  expect(combatTip(p, 11, false)).toBe('')
  p.invulnerable = 1
  expect(combatTip(p, 20, false)).toContain('解除保护')
  p.hp = 0
  expect(combatTip(p, 20, false)).toBe('')
})

it('reports last-second XP gaps and respects tiebreakers on equal XP', () => {
  const p = createActor(0, '你', { x: 0, z: 0 }, 0)
  const a = createActor(1, '苍苔', { x: 0, z: 0 }, 0)
  expect(finishGap(p, [a, p])).toBe('与榜首同分')
  expect(finishGap(p, [p, a])).toBe('同分居首')
  a.xp += 4
  expect(finishGap(p, [a, p])).toBe('差 4')
  p.xp += 7
  expect(finishGap(p, [p, a])).toBe('领先 3')
  expect(killMarkup(p, a, 1, true).finisher).toContain('残血反击')
  expect(killMarkup(p, a, 3, true).finisher).toContain('3 连杀')
})

it('retains crossfire directions while merging repeated and wrapped incoming bearings', () => {
  const hits: Parameters<typeof markBearing>[0] = []
  markBearing(hits, Math.PI - .1, 0)
  markBearing(hits, 0, .1)
  markBearing(hits, -Math.PI + .1, .2)
  expect(hits.map(h => h.at)).toEqual([.2, .1])
  markBearing(hits, Math.PI / 2, .21)
  markBearing(hits, -Math.PI / 2, .22)
  expect(hits.map(h => h.at)).toEqual([.22, .21, .2])
  markBearing(hits, 1, 1)
  expect(hits).toEqual([{ angle: 1, at: 1 }])
})

it('keeps the rank list out of a close fight until a stable slot opens', () => {
  const dock = new StandingsDock()
  const tall = { ...face, bottom: floor }
  dock.place(board, floor, [tall], [tall], 1)
  expect(dock.compact).toBe(true)
  dock.place(board, floor, [face], [], 1.1)
  expect(dock.compact).toBe(true)
  expect(dock.place(board, floor, [face], [], 1.2)?.drop).toBeGreaterThan(0)
  expect(dock.compact).toBe(false)
  dock.place(board, floor, [tall], [tall], 1.3)
  expect(dock.compact).toBe(true)
  dock.place(undefined, floor, [], [], 1.4)
  expect(dock.compact).toBe(false)
})

it('reserves visible torsos for a right-edge fight even when the head has left the viewport', () => {
  const rival = createActor(2, '燃石', { x: 4, z: 5 }, 0)
  const visible = clippedOpponent(rival, p => p.y > .9 ? null : { x: 950, y: 380 - p.y * 220 }, 1024, 576)
  expect(visible).toBeDefined()
  expect(visible!.top).toBeLessThan(190)
  expect(visible!.bottom).toBe(380)
  expect(clippedOpponent(rival, () => null, 1024, 576)).toBeUndefined()
  expect(clippedOpponent(rival, () => ({ x: 210, y: 190 }), 1024, 576)).toBeUndefined()
})

it('can clear a top panel for close eyes above a visible neck, even without a name anchor', () => {
  const actor = createActor(1, '夜鸮', { x: 2, z: 4 }, 0)
  const clock = { left: 720, right: 960, top: 18, bottom: 116 }
  const head = nearHead(actor, p => p.y > actor.height ? null : { x: 850, y: 520 - p.y * 245 }, 945)!
  expect(clearStandingsUntil(clock, [head], 1, 0)).toBeGreaterThan(1)
  expect(nearHead(actor, () => null, 945)).toBeUndefined()
  expect(nearHead(actor, () => ({ x: 850, y: 700 }), 945)).toBeUndefined()
})
