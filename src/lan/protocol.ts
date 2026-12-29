import type { Actor, Arrow, Command, Crystal, GameEvent, Orb, Role } from '../core/types'

export const NAME_PATTERN = /^[\u3400-\u9fffA-Za-z0-9_-]{1,10}$/u
export type Seat = 0 | 1
export interface Player {
  name: string
  role: Role
  ready: boolean
}

/** All IDs on the wire are server IDs. Only the renderer maps the local seat to 0. */
export interface Snapshot {
  tick: number
  actors: Actor[]
  arrows: Arrow[]
  crystals: Crystal[]
  orbs: Orb[]
  events: { tick: number; events: GameEvent[] }[]
}

export type ClientMessage =
  | { type: 'ready'; name: string; role: Role }
  | { type: 'unready' | 'loaded' | 'idle' | 'rematch' }
  // Discard in-flight input from before a death, even if it arrives after respawn.
  | { type: 'input'; command: Omit<Command, 'camera'>; life: number }

export type ServerMessage =
  | { type: 'lobby'; seat: Seat; players: (Player | null)[]; notice?: string }
  | { type: 'prepare'; seed: number; players: Player[]; snapshot: Snapshot }
  | { type: 'countdown'; seconds: number }
  | { type: 'frame'; snapshot: Snapshot }
  | { type: 'results'; ranks: Actor[] }
  | { type: 'error'; message: string }
