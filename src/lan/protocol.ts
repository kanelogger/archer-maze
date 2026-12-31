import type { Actor, Arrow, Command, Crystal, GameEvent, Orb, Role } from '../core/types'

export const NAME_PATTERN = /^[\u3400-\u9fffA-Za-z0-9_-]{1,10}$/u
export const MAX_PLAYERS = 8
export type Seat = number

export interface Player {
  name: string
  role: Role
  ready: boolean
  host: boolean
  /** Role picked by the host; the player can no longer change it. */
  locked: boolean
}

/** All IDs on the wire are server IDs. Only the renderer maps the local seat to 0. */
export interface Snapshot {
  tick: number
  actors: Actor[]
  arrows: Arrow[]
  crystals: Crystal[]
  orbs: Orb[]
  events: { tick: number; events: GameEvent[] }[]
  // One 30 Hz packet covers two simulation steps. Recover the intervening
  // pose and airborne shafts without sending all the scenery twice.
  between?: { actors:Partial<Actor>[]; arrows:Arrow[] }
}

export type ClientMessage =
  | { type: 'ready'; name: string; role: Role }
  | { type: 'unready' | 'loaded' | 'idle' | 'rematch' }
  // Discard in-flight input from before a death, even if it arrives after respawn.
  | { type: 'input'; command: Omit<Command, 'camera'>; life: number }
  // Host-only role draft controls.
  | { type: 'ban'; role: Role | null }
  | { type: 'assign'; seat: Seat; role: Role | null }

export type ServerMessage =
  | {
    type: 'lobby'; seat: Seat; players: (Player | null)[]; banned: Role | null; notice?: string
  }
  | { type: 'prepare'; seed: number; players: Player[]; snapshot: Snapshot }
  | { type: 'loading'; loaded: Seat[] }
  | { type: 'countdown'; seconds: number }
  | { type: 'frame'; snapshot: Snapshot }
  | { type: 'results'; ranks: Actor[] }
  | { type: 'rematch'; waiting: Seat[] }
  | { type: 'error'; message: string }
