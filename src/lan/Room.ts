import { STEP } from '../config/balance'
import { cancelDraw } from '../core/combat'
import { GameSimulation } from '../core/GameSimulation'
import { clamp } from '../core/math'
import type { Actor, Command, Role } from '../core/types'
import {
  MAX_PLAYERS, NAME_PATTERN,
  type ClientMessage, type Player, type Seat, type ServerMessage, type Snapshot,
} from './protocol'

export interface Peer {
  send(text: string): unknown
  close(code: number, reason: string): unknown
}

const SECOND = Math.round(1 / STEP)
const SEATS: Seat[] = Array.from({ length: MAX_PLAYERS }, (_, seat) => seat)
const ROLE_OTHER: Record<Role, Role> = { archer: 'assassin', assassin: 'archer' }

function send(peer: Peer, message: ServerMessage) {
  peer.send(JSON.stringify(message))
}

// Only extract input fields. Seat, camera, charge duration and hits belong to the server.
function commandFrom(data: Omit<Command, 'camera'>): Command | undefined {
  if (!data?.move || !Number.isFinite(data.yaw) || !Number.isFinite(data.pitch)) return
  const { x, z } = data.move
  if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > 1 || Math.abs(z) > 1) return
  if (typeof data.draw !== 'boolean' || typeof data.release !== 'boolean') return
  return {
    move: { x, z },
    yaw: data.yaw,
    pitch: clamp(data.pitch, -40 * Math.PI / 180, 25 * Math.PI / 180),
    draw: data.draw,
    release: data.release,
    pressed: data.pressed === true,
    held: data.held === true,
    cancel: data.cancel === true,
    evade: data.evade === true,
    jump: data.jump === true,
  }
}

class InputBuffer {
  private latest?: Command
  private edges: Command[] = []
  private expires = 0

  push(command: Command, tick: number) {
    // Keep quick taps and cancellations in order even if several packets arrive
    // in one tick. Never build up a queue of old movement or camera samples.
    if (command.pressed || command.release || command.cancel || command.evade || command.jump) {
      if (this.edges.length >= 8) return
      this.edges.push(command)
    }
    this.latest = {
      ...command, pressed: false, release: false, cancel: false, evade: false, jump: false,
      draw: command.draw && !command.release && !command.cancel,
    }
    this.expires = tick + SECOND / 2
  }

  clear(actor?: Actor) {
    this.latest = undefined
    this.edges.length = 0
    if (actor) cancelDraw(actor)
  }

  read(actor: Actor, tick: number) {
    if (!actor.hp || tick >= this.expires) this.clear(actor)
    return this.edges.shift() ?? this.latest
  }
}

interface Client {
  player: { name: string; role: Role; ready: boolean; locked: boolean }
  peer: Peer
  loaded: boolean
  inResults: boolean
  input: InputBuffer
}

interface Match {
  game: GameSimulation
  loading: number
  countdown: number
  events: Snapshot['events']
  first?:Pick<Snapshot,'actors'|'arrows'>
  loaded: Set<Seat>
}

// Snapshots are encoded synchronously before the next simulation tick.
function actorChanges(from:Actor,now:Actor) {
  const row:Record<string,Actor[keyof Actor]>={}
  for(const k in from) {
    const key=k as keyof Actor
    if(from[key]!==now[key])row[key]=from[key]
  }
  return row as Partial<Actor>
}

function snapshot({ game, events, first }: Match): Snapshot {
  const { tick, actors, arrows, crystals, orbs } = game
  const between=first&&{
    actors:first.actors.map((a,i)=>actorChanges(a,actors[i])),
    arrows:first.arrows,
  }
  return { tick, actors, arrows, crystals, orbs, events, between }
}

/** One room, one to eight peers. Only step() advances the match clock, at 60 Hz. */
export class Room {
  private clients: (Client | undefined)[] = Array.from({ length: MAX_PLAYERS }, () => undefined)
  private match?: Match
  private hostSeat = 0
  private banned: Role | null = null

  constructor(private nextSeed: () => number) {}

  /** Host is whoever occupies the earliest still-connected seat. */
  private seats(): Seat[] {
    return SEATS.filter(seat => this.clients[seat])
  }

  private roster(): (Player | null)[] {
    return this.clients.map((client, seat) => client ? {
      name: client.player.name,
      role: client.player.role,
      ready: client.player.ready,
      host: seat === this.hostSeat,
      locked: client.player.locked,
    } : null)
  }

  private connected(): Client[] {
    return this.seats().map(seat => this.clients[seat]!)
  }

  connect(peer: Peer) {
    if (this.match) {
      send(peer, { type: 'error', message: '对局进行中，请等待本局结束' })
      peer.close(4002, '对局进行中')
      return
    }
    const seat = this.clients.findIndex(client => !client)
    if (seat < 0) {
      send(peer, { type: 'error', message: '房间已满（最多 8 人）' })
      peer.close(4001, '房间已满')
      return
    }
    if (!this.seats().length) {
      this.hostSeat = seat
      this.banned = null
    }
    this.clients[seat] = {
      peer, player: { name: '玩家' + (seat + 1), role: 'archer', ready: false, locked: false },
      loaded: false, inResults: false, input: new InputBuffer(),
    }
    this.lobby()
  }

  disconnect(peer: Peer) {
    const seat = this.clients.findIndex(client => client?.peer === peer)
    if (seat < 0) return
    const leaving = this.clients[seat]!
    this.clients[seat] = undefined
    const left = leaving.player.name
    const wasHost = this.hostSeat === seat
    if (wasHost) this.hostSeat = this.seats()[0] ?? 0
    if (!this.seats().length) {
      this.match = undefined
      this.hostSeat = 0
      this.banned = null
      return
    }
    const match = this.match
    if (match) {
      if (match.loading || match.countdown) {
        this.reset()
        this.lobby(`${left} 已离开，本局取消`)
        return
      }
      // The match is already running: let a bot finish the abandoned seat.
      match.game.abandon(seat)
      match.loaded.delete(seat)
      leaving.input.clear()
      return
    }
    if (leaving.inResults) {
      this.announceRematch()
      if (!this.connected().some(client => client.inResults)) this.lobby(`${left} 已离开`)
      return
    }
    const hostChanged = wasHost ? `，${this.clients[this.hostSeat]!.player.name} 成为新一任房主` : ''
    this.lobby(`${left} 已离开${hostChanged}`)
  }

  private reset(inResults = false) {
    this.match = undefined
    for (const client of this.clients) {
      if (!client) continue
      client.player.ready = client.loaded = false
      client.inResults = inResults
      client.input.clear()
    }
  }

  private lobby(notice?: string) {
    const players = this.roster()
    for (const seat of this.seats()) {
      const client = this.clients[seat]!
      if (client.inResults) continue
      send(client.peer, { type: 'lobby', seat, players, banned: this.banned, notice })
    }
  }

  private announceRematch() {
    const waiting = this.seats().filter(seat => !this.clients[seat]!.inResults)
    this.broadcast({ type: 'rematch', waiting })
  }

  private broadcast(message: ServerMessage) {
    const text = JSON.stringify(message)
    for (const client of this.clients) client?.peer.send(text)
  }

  private start() {
    const humans = this.clients.map(client => client ? {
      name: client.player.name, role: client.player.role,
    } : null)
    const players = this.roster().filter((player): player is Player => player !== null)
    const seed = this.nextSeed()
    const game = new GameSimulation(seed, false, 'archer', humans)
    this.match = { game, loading: 45 * SECOND, countdown: 3 * SECOND, events: [], loaded: new Set() }
    this.broadcast({ type: 'prepare', seed, players, snapshot: snapshot(this.match) })
  }

  private draft(seat: Seat, message: Extract<ClientMessage, { type: 'ban' | 'assign' }>) {
    const client = this.clients[seat]!
    if (seat !== this.hostSeat) {
      send(client.peer, { type: 'error', message: '只有房主可以禁用或分配职业' })
      return false
    }
    if (message.type === 'ban') {
      const role = message.role
      if (role !== null && role !== 'archer' && role !== 'assassin') return false
      this.banned = role
      if (role) {
        for (const other of this.connected()) {
          if (other.player.role === role) {
            other.player.role = ROLE_OTHER[role]
            other.player.ready = false
          }
        }
      }
      // The host is drafting, not readying: make them confirm the setup.
      client.player.ready = false
      return true
    }
    const target = this.clients[message.seat]
    const role = message.role
    if (!target || (role !== null && role !== 'archer' && role !== 'assassin')) return false
    if (role !== null && role === this.banned) {
      send(client.peer, { type: 'error', message: '该职业已被禁用' })
      return false
    }
    if (role === null) {
      target.player.locked = false
    } else {
      if (target.player.role !== role) target.player.ready = false
      target.player.role = role
      target.player.locked = true
    }
    if (target !== client) target.player.ready = false
    client.player.ready = false
    return true
  }

  receive(peer: Peer, raw: string) {
    if (raw.length > 1024) return
    const seat = this.clients.findIndex(client => client?.peer === peer)
    const client = this.clients[seat]
    if (!client) return
    let message: ClientMessage
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    const match = this.match
    if (!match) {
      if (client.inResults) {
        if (message.type !== 'rematch') return
        client.inResults = false
        this.lobby()
        this.announceRematch()
        return
      }
      if (message.type === 'ban' || message.type === 'assign') {
        if (this.draft(seat, message)) this.lobby()
        return
      }
      if (message.type === 'ready') {
        const name = typeof message.name === 'string' ? message.name.trim() : ''
        if (!NAME_PATTERN.test(name)) {
          send(peer, { type: 'error', message: '请检查昵称和职业' })
          return
        }
        const role = client.player.locked ? client.player.role : message.role
        if (role !== 'archer' && role !== 'assassin') {
          send(peer, { type: 'error', message: '请检查昵称和职业' })
          return
        }
        if (role === this.banned) {
          send(peer, { type: 'error', message: '该职业已被房主禁用，请换一个' })
          return
        }
        if (this.seats().some(other => other !== seat && this.clients[other]!.player.name === name)) {
          send(peer, { type: 'error', message: '已有玩家使用这个昵称，请换一个' })
          return
        }
        client.player = { ...client.player, name, role, ready: true }
      } else if (message.type === 'unready') {
        client.player.ready = false
      } else return
      this.lobby()
      const connected = this.connected()
      if (connected.length && connected.every(other => other.player.ready)) this.start()
      return
    }
    if (match.loading && message.type === 'loaded') {
      if (client.loaded) return
      client.loaded = true
      match.loaded.add(seat)
      this.broadcast({ type: 'loading', loaded: [...match.loaded].sort((a, b) => a - b) })
      const connected = this.connected()
      if (connected.every(other => other.loaded)) {
        match.loading = 0
        this.broadcast({ type: 'countdown', seconds: match.countdown / SECOND })
      }
      return
    }
    if (match.countdown) return
    const actor = match.game.actors[seat]
    if (message.type === 'idle') client.input.clear(actor)
    if (message.type === 'input' && actor.hp && message.life === actor.deaths) {
      const command = commandFrom(message.command)
      if (command) client.input.push(command, match.game.tick)
    }
  }

  step() {
    const match = this.match
    if (!match) return
    if (match.loading) {
      if (!--match.loading) {
        this.reset()
        this.lobby('加载超时，请重新准备')
      }
      return
    }
    if (match.countdown) {
      if (--match.countdown % SECOND === 0)
        this.broadcast({ type: 'countdown', seconds: match.countdown / SECOND })
      return
    }
    const { game, events } = match
    game.stepDuel(this.clients.map((client, seat) => client?.input.read(game.actors[seat], game.tick)))
    // The simulation clears its event array on every tick. Keep both ticks'
    // events so an instant arrow impact or a slash + hit cannot disappear.
    if (game.events.length) events.push({ tick: game.tick, events: game.events.slice() })
    if (game.tick % 2 === 0 || game.done) {
      this.broadcast({ type: 'frame', snapshot: snapshot(match) })
      events.length = 0
      match.first=undefined
    }else{
      match.first={
        actors:game.actors.map(a=>({...a})),
        arrows:game.arrows.map(a=>({...a,velocity:{...a.velocity}})),
      }
    }
    if (game.done) {
      this.broadcast({ type: 'results', ranks: game.rankings() })
      this.reset(true)
    }
  }
}
