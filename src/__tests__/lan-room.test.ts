import { describe, expect, it } from 'vitest'
import { MATCH_TIME, STEP } from '../config/balance'
import type { Command, Role } from '../core/types'
import { Room } from '../lan/Room'
import type { ClientMessage, ServerMessage } from '../lan/protocol'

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
  input(patch: Partial<Command>, life = 0) {
    this.emit({ type: 'input', command: { ...idle, ...patch }, life })
  }
}

function pair() {
  let seed = 7
  const room = new Room(() => seed++)
  const a = new Client(room), b = new Client(room)
  function advance(count: number) {
    for (let i = 0; i < count; i++) room.step()
  }
  function play() {
    a.ready('甲')
    b.ready('乙', 'assassin')
    a.emit({ type: 'loaded' })
    b.emit({ type: 'loaded' })
    advance(3 * second)
  }
  return { room, a, b, advance, play }
}

describe('authoritative two-player room', () => {
  it('locks each seat to its connection, validates names and resets on departure', () => {
    const { room, a, b } = pair()
    expect(a.get('lobby').seat).toBe(0)
    expect(b.get('lobby').seat).toBe(1)
    const extra = new Client(room)
    expect(extra.closed).toBe(4001)
    extra.ready('多余')
    room.disconnect(extra)
    a.ready('<img>')
    a.get('error')
    a.ready(' Kane_1 ')
    b.ready('Kane_1')
    b.get('error')
    expect(a.get('lobby').players[0]).toMatchObject({ name: 'Kane_1', ready: true })
    a.emit({ type: 'unready' })
    b.ready('玩家-B')
    a.ready('新职业', 'assassin')
    expect(a.get('prepare').players[0].role).toBe('assassin')
    room.disconnect(a)
    expect(b.get('lobby').players).toEqual([null, expect.objectContaining({ ready: false })])
    expect(new Client(room).get('lobby').seat).toBe(0)
  })

  it('waits for both scenes, then counts down together without advancing the match', () => {
    const { a, b, advance } = pair()
    a.ready('甲')
    b.ready('乙')
    expect(a.get('prepare').snapshot.tick).toBe(0)
    expect(a.last).toBe(b.last)
    a.emit({ type: 'loaded' })
    a.emit({ type: 'loaded' })
    advance(second * 4)
    a.get('prepare')
    b.emit({ type: 'loaded' })
    for (let n = 3; n >= 0; n--) {
      expect(a.get('countdown').seconds).toBe(n)
      expect(a.last).toBe(b.last)
      if (n) advance(second)
    }
    advance(1)
    a.get('countdown')
    advance(1)
    expect(a.get('frame').snapshot.tick).toBe(2)
  })

  it('recovers from a failed load and a disconnect during play', () => {
    const { room, a, b, advance, play } = pair()
    a.ready('甲')
    b.ready('乙')
    advance(second * 45)
    expect(a.get('lobby').notice).toContain('超时')
    play()
    advance(2)
    a.get('frame')
    room.disconnect(b)
    advance(10)
    expect(a.get('lobby').notice).toContain('离开')
  })

  it('preserves tap edges and both ticks of events, discards stale inputs and cancels idle draws', () => {
    const { room, a, b, advance, play } = pair()
    play()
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

  it('agrees on death and respawn, excludes previous-life packets and allows the new life to act', () => {
    const { a, b, advance, play } = pair()
    play()
    for (let i = 0; i < 10; i++) {
      b.input({ yaw: Math.PI, move: { x: 0, z: -1 }, held: true })
      advance(10)
    }
    expect(a.last).toBe(b.last)
    expect(a.get('frame').snapshot.actors[0]).toMatchObject({ hp: 0, deaths: 1 })
    expect(b.get('frame').snapshot.actors[1].kills).toBe(1)
    b.emit({ type: 'idle' })
    advance(2 * second)
    expect(a.get('frame').snapshot.actors[0].hp).toBeGreaterThan(0)
    const tap = { draw: true, release: true }
    a.input(tap, 0)
    advance(2)
    expect(a.get('frame').snapshot.events).toHaveLength(0)
    a.input(tap, 1)
    advance(2)
    expect(a.get('frame').snapshot.events[0].events[0].type).toBe('shot')
  })

  it('finishes a full round with the same final frame and ranks and waits for individual rematches', () => {
    const { a, b, advance, play } = pair()
    play()
    advance(MATCH_TIME * second)
    expect(a.get('frame', a.previous).snapshot.tick).toBe(MATCH_TIME * second)
    expect(a.get('results').ranks).toHaveLength(2)
    expect(a.last).toBe(b.last)
    a.emit({ type: 'rematch' })
    a.ready('甲')
    a.get('lobby')
    b.get('results')
    b.emit({ type: 'rematch' })
    b.ready('乙')
    expect(a.get('prepare')).toMatchObject({ seed: 8, snapshot: { tick: 0 } })
    expect(a.last).toBe(b.last)
  })
})

it('relays one evasive step per physical press, never repeats on the held movement packet', () => {
  const {a,b,advance,play}=pair()
  play()
  advance(2)
  const start=a.get('frame').snapshot
  const first = start.actors[0]
  a.input({move:{x:1,z:0},evade:true,draw:true})
  advance(2)
  const frame=a.get('frame').snapshot
  const remote=b.get('frame').snapshot
  expect(frame).toEqual(remote)
  expect(frame.events.flatMap(v=>v.events).filter(e=>e.type==='evade')).toHaveLength(1)
  expect(frame.actors[0].stepCooldown).toBeGreaterThan(3)
  expect(frame.actors[0].charging).toBe(true)
  for(let i=0;i<6;i++){
    advance(2)
    expect(a.get('frame').snapshot.events.flatMap(v=>v.events).some(e=>e.type==='evade')).toBe(false)
  }
  const end=a.get('frame').snapshot.actors[0]
  expect(end.x-first.x).toBeGreaterThan(2.8)
  expect(end.x-first.x).toBeLessThan(3.1)
})
