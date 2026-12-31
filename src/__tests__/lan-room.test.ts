import { describe, expect, it } from 'vitest'
import { MATCH_TIME, STEP } from '../config/balance'
import { stepLength, stepTicks } from '../core/Footing'
import type { Command, Role } from '../core/types'
import { Room } from '../lan/Room'
import { MAX_PLAYERS, type ClientMessage, type ServerMessage } from '../lan/protocol'

const second = Math.round(1 / STEP)
const idle = { move: { x: 0, z: 0 }, yaw: 0, pitch: 0, draw: false, release: false }

class Client {
  last = ''
  previous = ''
  closed?: number
  constructor(readonly room: Room) { room.connect(this) }
  send(text: string) {
    this.previous = this.last
    this.last = text
  }
  close(code: number) { this.closed = code }
  get<T extends ServerMessage['type']>(type: T, raw = this.last) {
    const message = JSON.parse(raw)
    expect(message.type).toBe(type)
    return message as Extract<ServerMessage, { type: T }>
  }
  emit(message: ClientMessage) { this.room.receive(this, JSON.stringify(message)) }
  ready(name: string, role: Role = 'archer') { this.emit({ type: 'ready', name, role }) }
  ban(role: Role | null) { this.emit({ type: 'ban', role }) }
  assign(seat: number, role: Role | null) { this.emit({ type: 'assign', seat, role }) }
  input(patch: Partial<Command>, life = 0) {
    this.emit({ type: 'input', command: { ...idle, ...patch }, life })
  }
}

function roomWith(count: number) {
  let seed = 7
  const room = new Room(() => seed++)
  const clients = Array.from({ length: count }, () => new Client(room))
  function advance(steps: number) {
    for (let i = 0; i < steps; i++) room.step()
  }
  function play(roles: Role[] = []) {
    clients.forEach((client, seat) => client.ready(`玩家${seat + 1}`, roles[seat] ?? 'archer'))
    clients.forEach(client => client.emit({ type: 'loaded' }))
    advance(3 * second)
  }
  return { room, clients, advance, play }
}

function pair() {
  const { room, clients: [a, b], advance, play } = roomWith(2)
  return { room, a, b, advance, play }
}

describe('authoritative LAN room (1–8 players)', () => {
  it('shows every joined player and empty seat, caps at eight, and migrates the host', () => {
    const { room, a, b } = pair()
    const first = a.get('lobby', a.previous)
    expect(first.seat).toBe(0)
    expect(first.players).toHaveLength(MAX_PLAYERS)
    expect(first.players[0]).toMatchObject({ name: '玩家1', host: true, ready: false })
    expect(first.players.slice(1)).toEqual(Array(7).fill(null))
    expect(b.get('lobby').players[1]).toMatchObject({ host: false })
    const rest = Array.from({ length: MAX_PLAYERS - 2 }, () => new Client(room))
    expect(rest.map(client => client.get('lobby').seat)).toEqual([2, 3, 4, 5, 6, 7])
    const extra = new Client(room)
    expect(extra.closed).toBe(4001)
    extra.ready('多余')
    room.disconnect(extra)
    rest[0].ready('丙')
    expect(b.get('lobby').players[2]).toMatchObject({ name: '丙', ready: true })
    a.ready('甲')
    expect(a.get('lobby').players[0]!.host).toBe(true)
    room.disconnect(a)
    const notice = b.get('lobby').notice
    expect(notice).toContain('甲')
    expect(notice).toContain('房主')
    expect(b.get('lobby').players[0]).toBeNull()
    expect(b.get('lobby').players[1]).toMatchObject({ host: true })
    // The new host owns the draft.
    b.ban('archer')
    expect(b.get('lobby').banned).toBe('archer')
    expect(rest[0].get('lobby').banned).toBe('archer')
  })

  it('lets only the host ban and assign roles, keeping the draft consistent', () => {
    const { a, b } = pair()
    b.ban('archer')
    b.get('error')
    expect(a.get('lobby').banned).toBeNull()
    b.assign(0, 'assassin')
    b.get('error')
    a.ready('甲')
    a.assign(1, 'assassin')
    expect(a.get('lobby').players[1]).toMatchObject({ role: 'assassin', locked: true, ready: false })
    expect(b.get('lobby').players[1]).toMatchObject({ role: 'assassin', locked: true })
    b.ready('乙', 'archer')
    // Locked role wins over the client's claimed role.
    expect(a.get('lobby').players[1]).toMatchObject({ role: 'assassin', ready: true })
    a.assign(1, null)
    expect(b.get('lobby').players[1]).toMatchObject({ locked: false, ready: false })
    a.ban('assassin')
    const after = b.get('lobby')
    expect(after.banned).toBe('assassin')
    expect(after.players[1]).toMatchObject({ role: 'archer', locked: false, ready: false })
    expect(after.players[0]!.ready).toBe(false)
    b.ready('乙', 'assassin')
    b.get('error')
    a.assign(1, 'assassin')
    a.get('error')
    // Duplicate names across the whole room are refused.
    b.ready('乙', 'archer')
    expect(a.get('lobby').players[1]).toMatchObject({ role: 'archer', ready: true })
    b.ready('甲', 'archer')
    b.get('error')
    b.ready('<img>')
    b.get('error')
    a.ready('甲', 'archer')
    expect(a.get('prepare').players.map(player => player.name)).toEqual(['甲', '乙'])
  })

  it('starts with a single human and fills the other seven seats with bots', () => {
    const { clients: [host], advance } = roomWith(1)
    host.ready('独行者', 'assassin')
    const prepare = host.get('prepare')
    expect(prepare.players).toHaveLength(1)
    expect(prepare.snapshot.actors).toHaveLength(MAX_PLAYERS)
    expect(prepare.snapshot.actors[0]).toMatchObject({ id: 0, name: '独行者', role: 'assassin' })
    expect(prepare.snapshot.actors.slice(1).every(actor => actor.name !== '独行者')).toBe(true)
    host.emit({ type: 'loaded' })
    expect(host.get('loading', host.previous).loaded).toEqual([0])
    expect(host.get('countdown').seconds).toBe(3)
    advance(3 * second)
    host.get('countdown')
    advance(2)
    expect(host.get('frame').snapshot.tick).toBe(2)
    // The seven bots move on their own after their first planning turn.
    advance(second)
    const frame = host.get('frame').snapshot
    const moved = frame.actors.slice(1).some((actor, id) => {
      const initial = prepare.snapshot.actors[id + 1]
      return Math.hypot(actor.x - initial.x, actor.z - initial.z) > 0.01
    })
    expect(moved).toBe(true)
  })

  it('shows loading progress for every human and counts down only when all scenes are ready', () => {
    const { clients: [a, b, c], advance } = roomWith(3)
    a.ready('甲')
    b.ready('乙', 'assassin')
    c.ready('丙')
    const prepare = a.get('prepare')
    expect(prepare.snapshot.actors).toHaveLength(MAX_PLAYERS)
    expect(prepare.snapshot.actors.slice(0, 3).map(actor => actor.name)).toEqual(['甲', '乙', '丙'])
    expect(a.last).toBe(c.last)
    a.emit({ type: 'loaded' })
    expect(b.get('loading').loaded).toEqual([0])
    advance(second * 4)
    a.get('loading')
    b.emit({ type: 'loaded' })
    expect(c.get('loading').loaded).toEqual([0, 1])
    expect(a.get('loading').loaded).toEqual([0, 1])
    c.emit({ type: 'loaded' })
    for (let n = 3; n >= 0; n--) {
      expect(a.get('countdown').seconds).toBe(n)
      expect(a.last).toBe(c.last)
      if (n) advance(second)
    }
    advance(1)
    expect(a.get('countdown').seconds).toBe(0)
    advance(1)
    expect(a.get('frame').snapshot.tick).toBe(2)
  })

  it('cancels the match when someone leaves while loading or after the load timeout', () => {
    const { room, a, b, advance } = pair()
    a.ready('甲')
    b.ready('乙')
    advance(second * 45)
    expect(a.get('lobby').notice).toContain('超时')
    a.ready('甲')
    b.ready('乙')
    expect(a.get('prepare').snapshot.tick).toBe(0)
    room.disconnect(b)
    expect(a.get('lobby').notice).toContain('取消')
    expect(a.get('lobby').players[1]).toBeNull()
  })

  it('hands a disconnected player to a bot mid-match and rejects newcomers until the match ends', () => {
    const { room, a, b, advance, play } = pair()
    play()
    advance(2)
    a.get('frame')
    room.disconnect(b)
    const before = a.get('frame').snapshot.tick
    advance(30)
    expect(a.get('frame').snapshot.tick).toBeGreaterThan(before)
    const extra = new Client(room)
    expect(extra.closed).toBe(4002)
    expect(extra.get('error').message).toContain('对局进行中')
  })

  it('preserves tap edges and both ticks of events, discards stale inputs and cancels idle draws', () => {
    const { room, a, b, advance, play } = pair()
    play(['archer', 'assassin'])
    room.receive(a, '{')
    room.receive(a, '{"type":"input","life":0,"command":null}')
    room.receive(a, '{"type":"input","life":0,"command":{"yaw":1e999}}')
    a.input({ draw: true, pressed: true, held: true })
    a.input({ draw: true, release: true })
    a.input({})
    b.input({ pressed: true })
    advance(2)
    expect(a.last).toBe(b.last)
    const { events } = a.get('frame').snapshot
    expect(events.map(group => group.tick)).toEqual([1, 2])
    expect(events[0].events[0]).toMatchObject({ type: 'slash', actor: 1 })
    expect(events[1].events[0]).toMatchObject({ type: 'shot', actor: 0 })
    advance(second)
    expect(a.get('frame').snapshot.events).toHaveLength(0)
    a.input({ draw: true, held: true, move: { x: 1, z: 0 } })
    advance(2)
    expect(a.get('frame').snapshot.actors[0].charging).toBe(true)
    a.emit({ type: 'idle' })
    advance(2)
    expect(a.get('frame').snapshot.actors[0]).toMatchObject({ charging: false, vx: 0 })
    a.input({ draw: true, held: true, move: { x: 1, z: 0 } })
    advance(second)
    expect(a.get('frame').snapshot.actors[0]).toMatchObject({ charging: false, vx: 0 })
  })

  it('finishes a full round with the same final frame and ranks and tracks rematch readiness', () => {
    const { a, b, advance, play } = pair()
    play()
    advance(MATCH_TIME * second)
    expect(a.get('frame', a.previous).snapshot.tick).toBe(MATCH_TIME * second)
    expect(a.get('results').ranks).toHaveLength(MAX_PLAYERS)
    expect(a.last).toBe(b.last)
    a.emit({ type: 'rematch' })
    expect(a.get('rematch').waiting).toEqual([0])
    expect(a.get('lobby', a.previous).players[0]!.ready).toBe(false)
    a.ready('甲')
    expect(a.get('lobby').players[0]!.ready).toBe(true)
    expect(b.get('rematch').waiting).toEqual([0])
    b.emit({ type: 'rematch' })
    expect(b.get('rematch').waiting).toEqual([0, 1])
    expect(b.get('lobby', b.previous).players[0]!.ready).toBe(true)
    b.ready('乙')
    expect(a.get('prepare')).toMatchObject({ seed: 8, snapshot: { tick: 0 } })
    expect(a.last).toBe(b.last)
  })
})

it('relays one evasive step per physical press, never repeats on the held movement packet', () => {
  const { a, b, advance, play } = pair()
  play()
  advance(2)
  const start = a.get('frame').snapshot
  const first = start.actors[0]
  a.input({ move: { x: 1, z: 0 }, evade: true, draw: true })
  advance(2)
  const frame = a.get('frame').snapshot
  const remote = b.get('frame').snapshot
  expect(frame).toEqual(remote)
  expect(frame.events.flatMap(v => v.events).filter(e => e.type === 'evade')).toHaveLength(1)
  expect(frame.actors[0].stepCooldown).toBeGreaterThan(3)
  expect(frame.actors[0].charging).toBe(true)
  for (let i = 2; i < stepTicks; i += 2) {
    advance(2)
    expect(a.get('frame').snapshot.events.flatMap(v => v.events).some(e => e.type === 'evade')).toBe(false)
  }
  const end = a.get('frame').snapshot.actors[0]
  expect(end.x - first.x).toBeCloseTo(stepLength, 6)
})

it('relays a jump edge and keeps vertical state authoritative', () => {
  const { a, advance, play } = pair()
  play()
  advance(2)
  a.input({ jump: true })
  advance(2)
  const actor = a.get('frame').snapshot.actors[0]
  expect(actor.y).toBeGreaterThan(0)
  expect(actor.vy).toBeGreaterThan(0)
})

it('sends the intermediate pose and airborne arrow with the next update, before the second tick',async()=>{
  const { DuelView }=await import('../lan/DuelView')
  const { Presentation }=await import('../scene/Presentation')
  const { a,b,play,advance }=pair()
  play()
  advance(2)
  const initial=a.get('frame').snapshot
  const view=new DuelView(7,1,initial)
  view.receive(initial,()=>{})
  const motion=new Presentation(view.actors)
  const origin={...view.actors[0]}
  motion.save()
  b.input({move:{x:1,z:0},evade:true,draw:true,release:true,pressed:true})
  advance(2)
  const end=a.get('frame').snapshot
  expect(end.tick).toBe(4)
  const intermediate=end.between!
  expect(intermediate.actors).toHaveLength(8)
  expect(intermediate.actors[1].x).not.toBe(end.actors[1].x)
  expect(JSON.stringify(intermediate.actors).length).toBeLessThan(JSON.stringify(end.actors).length)
  const updates:number[]=[]
  view.receive(end,()=>{
    if(view.tick===3) {
      expect(view.actors[0].x).toBe(intermediate.actors[1].x)
      expect(view.arrows.find(p=>p.owner===0)).toMatchObject({age:STEP,owner:0})
      motion.saveMiddle()
    }
    updates.push(view.actors[0].x)
  })
  expect(updates).toEqual([intermediate.actors[1].x,end.actors[1].x])
  expect(motion.sample(.25)[0].x).toBeCloseTo((origin.x+updates[0])/2,7)
  expect(motion.sample(.75)[0].x).toBeCloseTo((updates[1]+updates[0])/2,7)
  expect(view.actors[0].x).toBe(end.actors[1].x)
  expect(end.actors[1].id).toBe(1)
})
