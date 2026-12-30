import { isHealing, MAGNET, MAX_CHARGE, STEP } from '../config/balance'
import { arrowSpeed, ballisticPitch, maxPitch, moveCircle, muzzle, sweep } from '../core/collision'
import { stepLength } from '../core/Footing'
import type { Gong } from '../core/Courtyard'
import type { GameSimulation } from '../core/GameSimulation'
import { clamp, distance } from '../core/math'
import { cell, center, neighbors } from '../core/maze'
import type { Actor, Command, Maze, Rng, Vec2 } from '../core/types'
import { findPath, planningTurn, visible } from './pathfinding'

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
    const cost =
      distance(bot, actor) +
      actor.hp +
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

function command(game: GameSimulation, bot: Actor, brain: Brain, random: Rng): Command {
  const candidate = brain.target === undefined ? undefined : game.actors[brain.target]
  const enemy = candidate && visible(game.maze, bot, candidate) && candidate.hp > 0 ? candidate : undefined
  const move = steer(game, bot, brain, enemy)
  const cmd:Command = { move, yaw: bot.yaw, pitch: turn(bot.pitch, 0), draw: false, release: false, cancel: false }
  if (!enemy) {
    brain.target = undefined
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
  if(brain.role==='hunter' && !bot.stepCooldown && game.time>=brain.reactAt &&
     enemy.role==='assassin' && range<4.97 && !bot.invulnerable) {
    // A visibly approaching blade, not a peek at an input packet. Try
    // two break angles with the same circle test as the human sidestep.
    const away=direction(enemy,bot)
    if(enemy.vx*away.x+enemy.vz*away.z>1.7){
      let clearance=1.32
      for(const side of [1,-1]){
        const x=.8*away.x+.6*away.z*side, z=.8*away.z-.6*away.x*side
        const end=moveCircle(game.maze,bot,{x:x*stepLength,z:z*stepLength},bot.radius)
        const gain=distance(end,enemy)-range
        if(gain<=clearance)continue
        cmd.evade=true
        cmd.move={x,z}
        clearance=gain
      }
    }
  }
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
  const lead = (range / speed) * 0.8
  const point = {
    x: enemy.x + enemy.vx * lead,
    z: enemy.z + enemy.vz * lead,
    y: enemy.height * 0.58,
  }
  const yaw = Math.atan2(point.x - bot.x, point.z - bot.z) + brain.yawError
  cmd.yaw = turn(bot.yaw, yaw)
  const from = muzzle({ ...bot, yaw: cmd.yaw })
  const pitch = Math.min(maxPitch(speed, from.y), ballisticPitch(from, point, speed) + brain.pitchError)
  cmd.pitch = turn(bot.pitch, pitch)
  if (bot.charge < minDraw || Math.cos(yaw - cmd.yaw) < 0.99999 || Math.abs(pitch - cmd.pitch) > 0.005)
    return cmd
  if (sweep(game.maze, from, point, [], bot.id)) {
    if (bot.charge >= BOT_MAX_DRAW) cmd.cancel = true
    return cmd
  }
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
