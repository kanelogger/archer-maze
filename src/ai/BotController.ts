import { isHealing, MAGNET, MAX_CHARGE, STEP, WALL_HEIGHT } from '../config/balance'
import { arrowSpeed, ballisticPitch, maxPitch, moveCircle, muzzle, sweep } from '../core/collision'
import { stepLength, stepTicks } from '../core/Footing'
import type { Gong } from '../core/Courtyard'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distance } from '../core/math'
import { cell, center, neighbors } from '../core/maze'
import type { Actor, Command, Maze, Rng, Vec2 } from '../core/types'
import { findPath, planningTurn, visible } from './pathfinding'
import { blockedByRing, jumpLead, observeJump, type JumpSight } from './HunterSight'

type Temperament = 'hunter' | 'roamer' | 'scavenger'
type State = 'FORAGE' | 'ENGAGE' | 'RETREAT'
const BOT_MAX_DRAW = MAX_CHARGE - 2 * STEP

interface Brain {
  role: Temperament
  state: State
  last: Vec2
  sampleTick: number
  recovering: boolean
  destination: Vec2
  path: number[]
  patrol: Vec2
  target?: number
  reactAt: number
  drawTime: number
  yawError: number
  pitchError: number
  plate?: Gong
  blade?: number
  notice: number
  lift?: JumpSight
  nextLeap: number
  steady: number
  flank?: Vec2
  turnAt: number
  plateRest: number
  visited: Map<number, number>
}

function position({ x, z }: Vec2): Vec2 {
  return { x, z }
}
function direction(from: Vec2, to: Vec2) {
  const d = distance(from, to)
  if (d < 0.16) return { x: 0, z: 0 }
  return { x: (to.x - from.x) / d, z: (to.z - from.z) / d }
}

function createBrain(bot: Actor, tick: number): Brain {
  const role = bot.id === 1 || bot.id === 2 ? 'hunter' : bot.id >= 6 ? 'scavenger' : 'roamer'
  return {
    role,
    state: 'FORAGE',
    last: position(bot),
    sampleTick: tick,
    recovering: false,
    destination: position(bot),
    path: [],
    patrol: position(bot),
    reactAt: 0,
    drawTime: 0,
    yawError: 0,
    pitchError: 0,
    notice: 0,
    nextLeap: 0,
    steady: 0,
    turnAt: 0,
    plateRest: 0,
    visited: new Map(),
  }
}

function threat(game: GameSimulation, bot: Actor, brain: Brain) {
  let best: Actor | undefined
  let score = Infinity
  for (const actor of game.actors) {
    if (actor === bot || !visible(game.maze, bot, actor) || actor.hp <= 0) continue
    // Favour nearby, wounded opponents. Avoid switching for marginal gains.
    const range = distance(bot, actor)
    const cost =
      range + actor.hp -
      (actor.role === 'assassin' && brain.role === 'hunter' && range < 10 ? 4 : 0) +
      (actor.invulnerable > 0 ? 25 : 0) -
      (actor.id === brain.target ? 3 : 0)
    if (cost < score) {
      best = actor
      score = cost
    }
  }
  return best
}

// A retreating archer shouldn't run through a pursuer to reach a health pickup.
function passesEnemy(bot: Actor, to: Vec2, enemy: Actor) {
  const dx = to.x - bot.x,
    dz = to.z - bot.z
  const dot = (enemy.x - bot.x) * dx + (enemy.z - bot.z) * dz
  if (dot <= 0) return false
  const t = Math.min(1, dot / (dx * dx + dz * dz))
  return distance(enemy, { x: bot.x + dx * t, z: bot.z + dz * t }) < 2
}

function loot(game: GameSimulation, bot: Actor, brain: Brain, enemy?: Actor) {
  let best: Vec2 | undefined
  let refuge: Vec2 | undefined
  let escapeLoot: Vec2 | undefined
  let escapeCost = Infinity
  let cost = Infinity
  for (const orb of game.orbs) {
    if (!visible(game.maze, bot, orb)) continue
    const healing = isHealing(orb.kind)
    if (
      ((healing && bot.hp < bot.maxHp) || (orb.kind === 'armor' && !bot.armor)) &&
      (!enemy || !passesEnemy(bot, orb, enemy)) &&
      (!refuge || distance(bot, orb) < distance(bot, refuge))
    )
      refuge = orb
    const priority =
      healing && bot.hp <= 2 ? 28 : brain.role === 'hunter' && orb.kind === 'claw' && !bot.claw ? 22 : 5
    const score = distance(bot, orb) - priority
    if (score < cost) {
      best = orb
      cost = score
    }
  }
  // Only visible crystals contribute to the value of a pile, even at corners.
  const scavenging = brain.role === 'scavenger'
  const gems = scavenging ? game.crystals.filter((g) => visible(game.maze, bot, g)) : game.crystals
  for (const gem of gems) {
    if (!scavenging && !visible(game.maze, bot, gem)) continue
    const d = distance(bot, gem)
    let score = d - (gem.natural ? 0 : 7) - Math.min(10, gem.value - 1)
    if (scavenging && !gem.natural) {
      let bundle = 0
      for (const other of gems) {
        if (distance(gem, other) < MAGNET) bundle += other.value
        if (bundle >= 15) break
      }
      score -= Math.min(15, bundle)
    }
    if (scavenging && enemy) {
      // Yield a contested pickup. While fleeing, detour only if doing so
      // increases separation from the threat. Healing and armor come first.
      const gap = distance(gem, enemy)
      if (gap <= d + 1.8 || passesEnemy(bot, gem, enemy)) continue
      if (gap >= distance(bot, enemy) + 1.4 && score < escapeCost) {
        escapeCost = score
        escapeLoot = gem
      }
    }
    if (score < cost) {
      best = gem
      cost = score
    }
  }
  return { best, cost, refuge: refuge ?? escapeLoot }
}

// Search two turns ahead for cover, without reading any hidden entity positions.
function escape(maze: Maze, bot: Actor, enemy: Actor) {
  const here = cell(bot)
  let best = -Infinity,
    away = center(here)
  for (const first of neighbors(maze, here)) {
    const penalty = passesEnemy(bot, center(first), enemy) ? 20 : 0
    for (const next of [first, ...neighbors(maze, first)]) {
      if (next === here) continue
      const goal = center(next)
      const score = distance(goal, enemy) + (visible(maze, enemy, goal) ? 0 : 5) - penalty
      if (score > best) {
        best = score
        away = goal
      }
    }
  }
  return away
}

// Favour unexplored exits and junctions rather than returning through a
// depleted lane. Memory belongs to this life and never stores hidden loot.
function explore(game: GameSimulation, bot: Actor, brain: Brain) {
  const exits = neighbors(game.maze, cell(bot))
  let best = -Infinity
  for (const i of exits) {
    const age = Math.min(24, game.time - (brain.visited.get(i) ?? -24))
    const score = age + neighbors(game.maze, i).length
    if (score > best) {
      best = score
      brain.patrol = center(i)
    }
  }
}

// A bell is a public signal, not an enemy locator. It attracts a hunter
// for a few seconds but never supplies a target, position or aim.
function investigate(game:GameSimulation,bot:Actor) {
  let cost=28
  let place:Vec2|undefined
  for(let i=0;i<game.maze.plazas.length;i++){
    const elapsed=(game.tick-game.chimes.last[i])*STEP
    if(elapsed<.27 || elapsed>3.7)continue
    const plaza=game.maze.plazas[i]
    const target=center(plaza)
    const d=distance(bot,target)
    if (d<3.7 || d>=cost)continue
    const path=findPath(game.maze,cell(bot),plaza)
    if(path.length>7 || path.length===0)continue
    cost=d
    place=target
  }
  return place
}

// Idle scavengers may ring an exposed plate, with a clear tell during
// the draw. Ignore targets on edge, overhead and beyond a safe approach.
function invitation(game:GameSimulation,bot:Actor,brain:Brain){
  if(game.time<brain.plateRest || bot.hp<3 || bot.invulnerable || game.time<12)return
  const previous=brain.plate
  if(previous && game.chimes.available(previous.plaza,game.tick) &&
     distance(bot,previous)>2.3 && visible(game.maze,bot,previous)) return previous
  let best:Gong|undefined,score=12
  for(const plate of game.chimes.plates){
    if(!game.chimes.available(plate.plaza,game.tick))continue
    const x=bot.x-plate.x,z=bot.z-plate.z
    const range=Math.hypot(x,z)
    if(range<4 || range>=score || x*Math.sin(plate.yaw)+z*Math.cos(plate.yaw)<.77*range)continue
    if(!visible(game.maze,bot,plate))continue
    best=plate
    score=range
  }
  return best
}

function plan(game: GameSimulation, bot: Actor, brain: Brain, random: Rng) {
  const { maze } = game
  const enemy = threat(game, bot, brain)
  const { best, cost, refuge } = loot(game, bot, brain, enemy)
  const range = enemy ? distance(bot, enemy) : Infinity
  const cautious = brain.role === 'scavenger'
  const aggressive = brain.role === 'hunter'
  const bell = !enemy && aggressive && cost>1.5 && bot.hp>1 ? investigate(game,bot) : undefined
  // One scavenger is a bell-ringer. The other keeps scouting quiet
  // corridors, leaving players an opportunity to trigger a bell themselves.
  const plate = !enemy && bot.id===6 && (brain.plate || cost>1) ? invitation(game,bot,brain) : undefined
  if(brain.plate && !plate && bot.charging)brain.reactAt=Math.max(brain.reactAt,game.time+.21)
  brain.plate=plate
  if (cautious) brain.visited.set(cell(bot), game.time)
  const retreat =
    enemy &&
    (bot.hp + bot.armor <= (aggressive ? 1 : 2) || (cautious && (enemy.level > bot.level || range < 8)))
  if (enemy && retreat) {
    brain.state = 'RETREAT'
    brain.destination = refuge ? position(refuge) : escape(maze, bot, enemy)
  } else if (enemy && (range <= 6 || (aggressive ? cost > -9 : !cautious && cost > 2))) {
    brain.state = 'ENGAGE'
    brain.destination = position(enemy)
  } else {
    brain.state = 'FORAGE'
    if (cautious) {
      if (!best) explore(game, bot, brain)
    } else if (distance(bot, brain.patrol) < 2) {
      brain.patrol = center(maze.open[Math.floor(random() * maze.open.length)])
    }
    const square = plate && center(maze.plazas[plate.plaza])
    brain.destination = square && distance(bot,square)>1.7 ? square : bell ?? (best ? position(best) : brain.patrol)
  }

  // Keep a snapshot for travel but never track or fire at actors behind a wall.
  const target = brain.state === 'FORAGE' && range > 10 ? undefined : enemy?.id
  if (target !== brain.target) {
    brain.target = target
    brain.flank = undefined
    brain.steady = 0
    brain.lift = undefined
    brain.reactAt = Math.max(brain.reactAt, game.time + (aggressive ? 0.19 : 0.3) + random() * 0.18)
  }
  const start = cell(bot)
  const finish = cell(brain.destination)
  const turning = brain.path[0] === start && finish !== start
  brain.path = findPath(maze, start, finish)
  if (turning) brain.path.unshift(start)
  brain.recovering = false
}

function steer(game: GameSimulation, bot: Actor, brain: Brain, enemy?: Actor) {
  if (game.tick - brain.sampleTick >= 36) {
    if (distance(bot, brain.last) < 0.3) {
      // Re-centre until the next allocated planning slot, then choose a new patrol.
      brain.recovering = true
      brain.path = []
      brain.patrol = position(bot)
    }
    brain.sampleTick = game.tick
    brain.last = position(bot)
  }
  if (brain.recovering) return direction(bot, center(cell(bot)))

  // At close range, strafe rather than pressing against the opponent.
  if (enemy && brain.state === 'ENGAGE' && distance(bot, enemy) < 5) {
    const side = Math.sin(game.time * 2.8 + bot.id) < 0 ? -1 : 1
    const toward = direction(bot, enemy)
    const push = enemy.role === 'assassin' || distance(bot, enemy) < 3 ? -0.6 : 0.5
    return { x: toward.z * side + toward.x * push, z: -toward.x * side + toward.z * push }
  }
  while (brain.path.length && distance(bot, center(brain.path[0])) < 0.68 * bot.scale) {
    brain.path.shift()
  }
  return direction(bot, brain.path.length ? center(brain.path[0]) : brain.destination)
}

function turn(yaw: number, target: number) {
  const delta = Math.atan2(Math.sin(target - yaw), Math.cos(target - yaw))
  return yaw + clamp(delta, -8 * STEP, 8 * STEP)
}

// A short walking adjustment and a full step use the same corner
// collision as a player. Prefer opposite exits on an otherwise tied flank.
const exits = [.37, -.37, .84, -.84, 0, 1.29, -1.29, 1.63, -1.63]
  .map(angle => ({ along: Math.cos(angle), across: Math.sin(angle) }))

function screenBlade(game: GameSimulation, bot: Actor, brain: Brain, blade: Actor, cmd: Command, range: number) {
  if (brain.recovering) return
  const away = direction(blade, bot)
  const closing = blade.vx * away.x + blade.vz * away.z
  const burst = closing > 13
  const dive = closing > 2.3 && Math.cos(Math.atan2(away.x, away.z) - blade.yaw) > .34
  const dash = !bot.stepCooldown && ((dive && range < 4.42) || (burst && range < 8.2))
  if (!dash && (range > 10.5 || (brain.state === 'RETREAT' && range > 5.2))) return
  // Keep the chosen exit briefly so two similar corners do not cause
  // oscillation. Seeing a charge can interrupt this ordinary sidestep.
  if (!dash && brain.flank && game.tick < brain.turnAt) {
    cmd.move = brain.flank
    return
  }
  const length = dash ? stepLength : 2.16
  const parity = bot.id % 2 ? 1 : -1
  let best = dash ? 1.19 : .22
  for (const { along, across } of exits) {
    const side = across * parity
    const x = away.x * along + away.z * side, z = away.z * along - away.x * side
    const end = moveCircle(game.maze, bot, { x: x * length, z: z * length }, bot.radius)
    const gain = distance(end, blade) - range
    const walk = distance(bot, end)
    if (walk < .46 * length) continue
    // Cross a fast approach. In a narrow lane with no lateral room
    // the same test favours slipping away along the wall.
    const lateral = Math.abs(away.x * (end.z - bot.z) - away.z * (end.x - bot.x))
    const score = gain + lateral * (dash ? burst ? 1.1 : .71 : .37) + .48 * (walk - length)
    if (score <= best) continue
    best = score
    cmd.move = { x, z }
    cmd.evade = dash
  }
  brain.flank = cmd.move
  brain.turnAt = game.tick + (cmd.evade ? stepTicks : 7)
}

// Defensive glances run at 10 Hz, staggered by actor. They never acquire
// a shot or read another player's inputs, cooldowns or destination. Drop a
// contact behind cover immediately and demand a fresh reaction on reappearance.
function watchBlade(game: GameSimulation, bot: Actor, brain: Brain, cmd: Command) {
  if (brain.role === 'roamer') return
  const previous = brain.blade
  let candidate = previous === undefined ? undefined : game.actors[previous]
  if (candidate && (!visible(game.maze, bot, candidate) || !candidate.hp)) candidate = undefined
  if ((game.tick + bot.id) % 6 === 0) {
    let nearest = 11.5
    for (const p of game.actors) {
      if (p === bot || !visible(game.maze, bot, p) || !p.hp || p.role !== 'assassin') continue
      const range = distance(bot, p)
      if (range < nearest) {
        nearest = range
        candidate = p
      }
    }
  }
  if (candidate?.id !== previous) {
    brain.blade = candidate?.id
    brain.notice = game.time + .17
    brain.flank = undefined
  }
  if (!candidate || game.time < brain.notice || bot.invulnerable) return
  const range = distance(bot, candidate)
  if (range > (brain.role === 'scavenger' ? 6.1 : 10.6)) return
  screenBlade(game, bot, brain, candidate, cmd, range)
  // A vault is readable and punishable on landing, not an immunity window.
  // Save it for the second approach when a hunter has spent its step.
  if (brain.role === 'hunter' && !cmd.evade && game.time >= brain.nextLeap &&
      range < (bot.stepCooldown ? 5.65 : 3.85) && bot.hp >= 2 &&
      candidate.vx * (bot.x - candidate.x) + candidate.vz * (bot.z - candidate.z) > range * 2.2) {
    cmd.jump = true
    brain.nextLeap = game.time + 5.2
  }
}

function command(game: GameSimulation, bot: Actor, brain: Brain, random: Rng): Command {
  const candidate = brain.target === undefined ? undefined : game.actors[brain.target]
  const enemy = candidate && visible(game.maze, bot, candidate) && candidate.hp > 0 ? candidate : undefined
  const move = steer(game, bot, brain, enemy)
  const cmd:Command = { move, yaw: bot.yaw, pitch: turn(bot.pitch, 0), draw: false, release: false, cancel: false }
  watchBlade(game, bot, brain, cmd)
  if (!enemy) {
    brain.target = undefined
    brain.lift = undefined
    const g=brain.plate
    if(g && game.chimes.available(g.plaza,game.tick) && visible(game.maze,bot,g) &&
        !bot.cooldown && distance(bot,g)>1.6) {
      const angle=Math.atan2(g.x-bot.x,g.z-bot.z)
      cmd.yaw=turn(bot.yaw,angle)
      const from=muzzle({...bot,yaw:cmd.yaw})
      const pitch=ballisticPitch(from,g,arrowSpeed(Math.max(.37,bot.charge)))
      cmd.pitch=turn(bot.pitch,pitch)
      if(Math.cos(angle-cmd.yaw)>.87) cmd.draw=true
      if(bot.charge>=.37 && Math.abs(cmd.pitch-pitch)<.006 && Math.cos(angle-cmd.yaw)>.9999){
        cmd.release=true
        brain.plateRest=game.time+8
        brain.plate=undefined
      }
      return cmd
    }
    cmd.cancel = bot.charging
    if (move.x || move.z) cmd.yaw = turn(bot.yaw, Math.atan2(move.x, move.z))
    return cmd
  }
  const range = distance(bot, enemy)
  const bearing = Math.atan2(enemy.x - bot.x, enemy.z - bot.z)
  cmd.yaw = turn(bot.yaw, bearing)
  brain.lift = brain.role === 'hunter' && enemy.y > 0
    ? observeJump(brain.lift, enemy.y, game.tick) : undefined
  const blade = brain.role === 'hunter' && enemy.role === 'assassin'
  if (blade && Math.hypot(enemy.vx, enemy.vz) > 14) brain.steady = game.tick + 6
  if (game.time < brain.reactAt || bot.cooldown > 0 || enemy.invulnerable > 0.4) {
    cmd.cancel = bot.charging
    return cmd
  }
  if (!bot.charging) {
    if (Math.cos(bearing - cmd.yaw) < 0.95) return cmd
    cmd.draw = true
    brain.drawTime = range <= 7 ? 0.12 + random() * 0.2 : Math.min(BOT_MAX_DRAW, 0.22 + range * 0.023)
    // Sample the error once per draw. Track the intercept through the entire
    // draw, so an opponent can read the aim and dodge before release.
    const spread = ((brain.role === 'hunter' ? 3 : brain.role === 'roamer' ? 4.5 : 6) * Math.PI) / 180
    brain.yawError = (random() * 2 - 1) * spread
    brain.pitchError = (random() * 2 - 1) * spread
  }

  const minDraw = Math.max(range > 7 ? 0.29 : 0, brain.drawTime)
  const speed = arrowSpeed(Math.max(minDraw, bot.charge))
  let lead = (range / speed) * .8
  if (blade) {
    // A burst is brief. Bound extrapolation, then let the opponent's
    // direction settle. Keep the original spread and angular speed.
    const run = Math.max(1, Math.hypot(enemy.vx, enemy.vz))
    const closing = ((bot.x - enemy.x) * enemy.vx + (bot.z - enemy.z) * enemy.vz) / Math.max(range, .01)
    lead = Math.min(.48, range / Math.max(8, speed + closing)) * Math.min(1, 11 / run) * .88
  }
  const point = {
    x: enemy.x + enemy.vx * lead,
    z: enemy.z + enemy.vz * lead,
    y: enemy.height * .58 + (brain.lift ? jumpLead(brain.lift, game.tick, enemy.y, bot.scale, range, speed) : 0),
  }
  const yaw = Math.atan2(point.x - bot.x, point.z - bot.z) + brain.yawError
  cmd.yaw = turn(bot.yaw, yaw)
  const from = muzzle({ ...bot, yaw: cmd.yaw })
  const pitch = Math.min(maxPitch(speed, from.y), ballisticPitch(from, point, speed) + brain.pitchError)
  cmd.pitch = turn(bot.pitch, pitch)
  if (bot.charge < minDraw || Math.cos(yaw - cmd.yaw) < 0.99999 || Math.abs(pitch - cmd.pitch) > 0.005)
    return cmd
  if (bot.y > 0 && from.y >= WALL_HEIGHT - .07) {
    cmd.cancel = bot.charge >= BOT_MAX_DRAW
    return cmd
  }
  if (blade && game.tick < brain.steady && bot.charge < BOT_MAX_DRAW) return cmd
  if (sweep(game.maze, from, point, [], bot.id)) {
    if (bot.charge >= BOT_MAX_DRAW) cmd.cancel = true
    return cmd
  }
  if (brain.role === 'hunter' && bot.charge < BOT_MAX_DRAW &&
      blockedByRing(game, bot, cmd, from, range / speed, speed)) return cmd
  cmd.release = true
  // Reacquire after each shot. Even at point-blank range there is a window to dodge.
  brain.reactAt = game.time + (brain.role === 'hunter' ? 0.58 : 0.74) + random() * 0.2
  return cmd
}

export class BotController {
  private readonly random: Rng
  private readonly brains = new Map<number, Brain>()
  constructor(random: Rng) {
    this.random = random
  }

  // Presentation may read the existing perception result without a
  // second visibility pass or access to the opponent's hidden position.
  isAlert(id: number) {
    return this.brains.get(id)?.target !== undefined
  }

  update(game: GameSimulation): Map<number, Command> {
    const commands = new Map<number, Command>()
    for (const bot of game.actors) {
      if (!game.allBots && game.isHuman(bot.id)) continue
      if (bot.hp <= 0) {
        this.brains.delete(bot.id)
        continue
      }
      let brain = this.brains.get(bot.id)
      if (!brain) {
        brain = createBrain(bot, game.tick)
        this.brains.set(bot.id, brain)
      }
      if (planningTurn(game.tick, bot.id)) plan(game, bot, brain, this.random)
      commands.set(bot.id, command(game, bot, brain, this.random))
    }
    return commands
  }
}
