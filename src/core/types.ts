export interface Vec2 { x: number; z: number }
export interface Vec3 extends Vec2 { y: number }
export type Rng = () => number
export interface Maze {
  walls: Uint8Array // 1 = solid
  open: number[]
  plazas: number[] // center cell indices
}
export type Role = 'archer' | 'assassin'
export type Power = 'claw' | 'growth' | 'armor' | 'speed' | 'heal' | 'leopard'
export interface Actor extends Vec2 {
  id: number
  name: string
  role: Role
  y: number
  vx: number
  vz: number
  vy: number
  yaw: number
  pitch: number // positive = up
  hp: number
  maxHp: number
  xp: number
  level: number
  scale: number
  radius: number
  height: number
  speed: number
  armor: number
  armorTime: number
  speedTime: number
  growth: number // stacks collected this life
  claw: boolean
  invulnerable: number
  respawn: number // seconds left, dead if hp <= 0
  kills: number
  deaths: number
  scoreTime: number
  charging: boolean
  charge: number // seconds
  cooldown: number
  stepCooldown?: number
  stepYaw?: number
  stepDelay?: number
  stagger?: number
  staggerYaw?: number
  parry?: number
}
export interface Arrow extends Vec3 {
  id: number
  owner: number
  damage: number
  claw?: boolean
  charged?: boolean
  returned?: boolean
  life?: number
  recalled?: number
  velocity: Vec3
  age: number
}
export interface Crystal extends Vec2 {
  id: number
  value: number
  natural: boolean
  age: number
  chime?: true
  pull?: Readonly<{ id:number; life:number; started:number }>
}
export interface Orb extends Vec2 { id: number; kind: Power }
export interface Aim {
  velocity: Vec3
  target: Vec3
  blocked: boolean
  outOfRange: boolean
  shard?:boolean
}
export interface Command {
  move: Vec2 // world space unit vector or zero
  yaw: number
  pitch: number
  draw: boolean
  pressed?: boolean
  held?: boolean
  cancel?: boolean
  evade?: boolean
  jump?: boolean
  release: boolean // tap supports draw + release same frame
  camera?: (shooter: Actor) => Vec3 // resolve after this tick's turn and movement
}
export interface GameEvent extends Vec2 {
  type: 'shot' | 'slash' | 'impact' | 'hurt' | 'kill' | 'respawn' | 'xp' | 'level' | 'power' | 'chime' | 'evade' | 'deflect' | 'shatter' | 'kick'
  actor: number // victim for hurt and kill, owner for shot, slash and impact
  source?: number // attacker
  value?: number // XP gained or damage
  crystal?: Crystal // Last position of a collected gem. Absent on converted powers.
  incoming?: Vec3 // Velocity at impact, before deflection by stone.
  shotSpeed?: number // Launch speed survives even if the first sweep consumes the arrow.
  arrival?: number // Fraction of the last fixed step up to the contact.
  flight?: Arrow // Unobstructed end of that step, only for interpolation before arrival.
  power?: Power
  plaza?: number
  hit?: Vec3
  armorLost?: number
  armorBroken?: boolean
  charged?: boolean
  returned?: boolean
  lethal?: boolean // Outcome at contact, before any later hit on the same actor.
  y?: number
  yaw?: number
  side?: -1 | 1
}
