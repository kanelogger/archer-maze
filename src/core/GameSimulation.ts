import { BotController } from '../ai/BotController'
import { cameraPose } from './cameraPose'
import { MatchHistory } from './MatchHistory'
import { Chimes } from './Chimes'
import { airborne, checkCharge, deflect, displacement, jump, openGuard, plant, stepDestination, stepIndex } from './Footing'
import { WallStep } from './WallStep'
import { gemPlane, recallTarget, resonate } from './Resonance'
import { chimeFlight, type Gong } from './Courtyard'
import {
  ARROW_CAP, ARROW_TTL, CELL, CRYSTALS, DROP_DELAY, GRAVITY, isHealing, isScheduled,
  LEVELS, MAGNET, MATCH_TIME, ORBS, POWERS, POWER_WEIGHT_TOTAL, SCHEDULED_KINDS, SCHEDULED_ORBS,
  type ScheduledPower, SIZE, STEP, VISION, WALL_HEIGHT, WEIGHTED_KINDS,
} from '../config/balance'
import { aim, hasLineOfSight, moveCircle, muzzle, sweep } from './collision'
import {
  advanceTimers, applyPower, attackDamage, cancelDraw, createActor, damage,
  die, isFullCharge, meleeTargets, moveSpeed, respawn, updateBow, updateMelee,
} from './combat'
import { distanceSq, forward, rng } from './math'
import { cell, center, createMaze, distances, neighbors, onRing, spawnPoint } from './maze'
import { compareRank, dropValue, splitDrop, statsFor } from './progression'
import type { Actor, Arrow, Command, Crystal, GameEvent, Maze, Orb, Rng, Role, Vec2, Vec3 } from './types'

const names = ['你', '夜鸮', '燃石', '苍苔', '岚', '青栎', '泡芙', '青柠']
const directions = [SIZE, 1, -SIZE, -1]
const zero = { x: 0, z: 0 }
const playerPitch = -0.15
type DuelPlayer = { name: string; role: Role }

// Orient each spawn down its longest open lane, with room behind the initial camera.
function lane(maze: Maze, i: number) {
  let length = 0, yaw = 0, delta = 0
  for (let d = 0; d < directions.length; d++) {
    const step = directions[d]
    let count = 0
    while (!maze.walls[i + (count + 1) * step]) count++
    if (count > length) {
      length = count
      delta = step
      yaw = d * Math.PI / 2
    }
  }
  return { i, length, yaw, delta }
}

export class GameSimulation {
  readonly maze: Maze
  readonly chimes: Chimes
  readonly entrance: Readonly<Vec2 & {yaw:number}>
  private advanced = 0
  readonly actors: Actor[] = []
  readonly crystals: Crystal[] = []
  readonly orbs: Orb[] = []
  readonly arrows: Arrow[] = []
  readonly events: GameEvent[] = []
  readonly history: MatchHistory
  readonly ledger = {
    initial: 0, natural: 0, converted: 0, minted: 0,
    lost: 0, expired: 0, overWall: 0,
  }
  tick = 0
  get time() { return this.tick * STEP }
  get done() { return this.time >= MATCH_TIME }

  private readonly bots?: BotController
  private readonly humans?: (DuelPlayer | null)[]
  private readonly duelArms?: number[]
  private readonly spawnRng: Rng
  private readonly crystalRng: Rng
  private readonly weightedRng: Rng
  private readonly timedRng: Rng
  private readonly healingRng: Rng
  private readonly dropRng: Rng
  private readonly lastSpawns = new Map<number, number>()
  private readonly orbZones: number[][]
  private nextOrbZone = 0
  private readonly magnets = Array.from({ length: SIZE * SIZE }, (): Actor[] => [])
  private readonly activeBuckets: Actor[][] = []
  private readonly sprays = new Map<number, { start: Vec2; delta: Vec2 }>()
  private readonly pendingSlashes: Array<{ attackerId: number; yaw: number; side: -1 | 1 }> = []
  private readonly wallSteps = names.map(() => new WallStep())
  private readonly nextSlashSide: Int8Array
  private nextWeightedTime = 0
  private nextId = 1

  constructor(seed: number, readonly allBots = false, playerRole: Role = 'archer', humans?: readonly (DuelPlayer | null)[]) {
    const arena = humans?.length === names.length
    const duel = humans && !arena ? humans : undefined
    if (humans) {
      if (allBots || (humans.length !== 2 && !arena)) throw Error('A human match requires two seats or an eight-seat arena')
      if (!arena && humans.some(player => !player)) throw Error('A duel requires two human players')
      if (arena && humans.every(player => !player)) throw Error('A match requires at least one human player')
    }
    this.maze = createMaze(rng(seed))
    this.chimes = new Chimes(this.maze)
    this.humans = humans ? [...humans] : undefined
    // No bots in the legacy two-seat duel; the arena keeps one so a
    // disconnected human can be taken over mid-match.
    if (!duel) this.bots = new BotController(rng(seed ^ 0x8e75))
    this.spawnRng = rng(seed ^ 0x4304)
    this.crystalRng = rng(seed ^ 0x52de)
    this.weightedRng = rng(seed ^ 0x91c0)
    this.timedRng = rng(seed ^ 0x6e32)
    this.healingRng = rng(seed ^ 0x47b1)
    this.dropRng = rng(seed ^ 0x95aa)
    const { open, plazas } = this.maze
    const ring = open.filter(onRing)
    const junctions = open.filter(i => neighbors(this.maze, i).length >= 3)
    this.orbZones = [ring, junctions, plazas, open]
    for (const i of plazas) this.placeWeightedOrb(i)

    if (duel) {
      // Opposite edges of a 3x3 plaza share a clear lane to the central power-up.
      const plaza = plazas[Math.floor(this.spawnRng() * plazas.length)]
      for (const [id, seat] of duel.entries()) {
        const player = seat!
        const i = plaza + (id ? SIZE : -SIZE)
        // Compensate for the offset shoulder view with the wall behind the archer.
        const yaw = id * Math.PI - (player.role === 'archer' ? 0.055 : 0)
        const actor = createActor(id, player.name, center(i), yaw, player.role)
        actor.pitch = -0.11
        this.actors.push(actor)
        this.lastSpawns.set(i, 0)
      }
    } else if (arena && humans) {
      const start = this.startLane()
      const first = humans[0]
      this.actors.push(createActor(0, first?.name ?? names[0], center(start.i), start.yaw, first?.role ?? 'archer'))
      this.lastSpawns.set(start.i, 0)
      for (let id = 1; id < names.length; id++) {
        const pos = this.spawn()
        const player = humans[id]
        this.actors.push(createActor(id, player?.name ?? names[id], pos, lane(this.maze, cell(pos)).yaw, player?.role ?? 'archer'))
      }
      for (const actor of this.actors) if (this.isHuman(actor.id)) actor.pitch = playerPitch
    } else {
      this.startSolo(playerRole)
    }
    if (duel || arena) this.duelArms = this.actors.map(a => cameraPose(this.maze, a, Infinity, 0).distance)
    // The first physical spawn is the survey origin. In a duel the guest
    // remaps its own seat to 0 only after this point, so it retains the
    // host's east, moon position, archways, lanterns and door locations.
    const {x,z,yaw}=this.actors[0]
    this.entrance={x,z,yaw}
    this.history = new MatchHistory(this.actors.length)
    this.history.setRole(this.actors[0].role)
    this.ledger.initial = this.actors.length * LEVELS[0]
    this.nextSlashSide = new Int8Array(this.actors.length).fill(1)
    this.addOrbs(ORBS.initial - this.orbs.length)
    this.scheduleWeightedOrbs()
    this.refillScheduledOrbs()
    this.refill(CRYSTALS.initial - this.crystals.length)
  }

  private startSolo(playerRole: Role) {
    const start = this.startLane()
    this.actors.push(createActor(0, names[0], center(start.i), start.yaw, playerRole))
    if (!this.allBots) this.actors[0].pitch = playerPitch
    this.lastSpawns.set(start.i, 0)
    for (let i = 1; i < names.length; i++) {
      const pos = this.spawn()
      this.actors.push(createActor(i, names[i], pos, lane(this.maze, cell(pos)).yaw))
    }

    // Two of the initial crystals lead the player towards the first plaza.
    const ahead = forward(start.yaw)
    const player = this.actors[0]
    for (const [steps, offset] of [[1, 0.7], [2, -0.55]]) {
      this.addNatural({
        x: player.x + ahead.x * steps * CELL + ahead.z * offset,
        z: player.z + ahead.z * steps * CELL - ahead.x * offset,
      })
    }
  }

  private startLane() {
    const options = this.maze.open.map(i => lane(this.maze, i))
      .filter(l => l.length >= 3 && !this.maze.walls[l.i - l.delta] && !this.maze.plazas.includes(l.i))
    const nearPlaza = options.filter(({ i, delta }) => {
      const dest = center(i + delta * 3)
      return this.maze.plazas.some(p => distanceSq(center(p), dest) <= CELL * CELL)
    })
    const pool = nearPlaza.length ? nearPlaza : options
    return pool[Math.floor(this.spawnRng() * pool.length)]
  }

  private spawn(opponent?: Actor) {
    for (const [i, time] of this.lastSpawns) {
      if (this.time - time >= 5) this.lastSpawns.delete(i)
    }
    const alive = this.actors.filter(a => a.hp > 0)
    const excluded = new Set(this.lastSpawns.keys())
    for (const orb of this.orbs) excluded.add(cell(orb))
    if (opponent) {
      // Farthest-point spawns can leave duelists searching the entire maze.
      // Prefer a nearby corner out of sight, with a short route back into play.
      const path = distances(this.maze, [cell(opponent)])
      const nearby = this.maze.open.filter(i => !excluded.has(i)
        && path[i] >= 3 * CELL && path[i] <= 5 * CELL
        && distanceSq(center(i), opponent) >= (2 * CELL) ** 2)
      if (nearby.length) {
        const hidden = nearby.filter(i => !hasLineOfSight(this.maze, center(i), opponent))
        const pool = hidden.length ? hidden : nearby
        const i = pool[Math.floor(this.spawnRng() * pool.length)]
        this.lastSpawns.set(i, this.time)
        return center(i)
      }
    }
    const pos = spawnPoint(this.maze, alive, excluded, this.spawnRng)
    this.lastSpawns.set(cell(pos), this.time)
    return pos
  }

  rankings(): Actor[] {
    return [...this.actors].sort(compareRank)
  }

  isHuman(id: number): boolean {
    return this.humans ? this.humans[id] != null : !this.allBots && id === 0
  }

  /** Hand a human seat to the bot controller after its connection drops. */
  abandon(id: number): void {
    if (this.humans?.[id]) this.humans[id] = null
  }

  botAlert(id: number) {
    return this.bots?.isAlert(id) ?? false
  }

  cancelDraw() {
    cancelDraw(this.actors[0])
  }

  setPlayerRole(role: Role): void {
    if (this.tick !== 0) return
    const player = this.actors[0]
    cancelDraw(player)
    player.role = role
    Object.assign(player, statsFor(player.xp, role))
    this.history.setRole(role)
  }

  step(input?: Command): void {
    this.advance([input])
  }

  stepDuel(inputs: readonly (Command | undefined)[]): void {
    if (!this.duelArms) throw Error('This match is not a duel')
    this.advance(inputs)
  }

  private advance(inputs: readonly (Command | undefined)[]): void {
    this.events.length = 0
    this.pendingSlashes.length = 0
    if (this.done) return
    this.tick++
    for (const actor of this.actors) advanceTimers(actor)
    const commands = this.bots?.update(this)
    for (const actor of this.actors) {
      if (actor.hp) this.control(actor, commands?.get(actor.id) ?? inputs[actor.id])
    }
    for (const actor of this.actors) if (actor.hp) airborne(actor)
    this.separate()
    this.collectOrbs()
    this.resolveSlashes()
    this.collectCrystals()
    this.flyArrows()
    // Keep the respawn frame free of stale commands and pickups at the spawn point.
    for (const actor of this.actors) {
      if (actor.hp || actor.respawn) continue
      const pos = this.spawn(this.duelArms ? this.actors.find(a => a.id !== actor.id) : undefined)
      respawn(actor, pos, lane(this.maze, cell(pos)).yaw)
      if (this.duelArms || (!this.allBots && !actor.id)) actor.pitch = playerPitch
      this.events.push({ type: 'respawn', actor: actor.id, ...pos })
    }
    if (this.duelArms) {
      for (const actor of this.actors) {
        this.duelArms[actor.id] = cameraPose(this.maze, actor, this.duelArms[actor.id], STEP).distance
      }
    }
    if (this.tick % Math.round(CRYSTALS.interval / STEP) === 0) {
      const paid = Math.min(this.advanced, CRYSTALS.batch)
      this.advanced -= paid
      if (paid < CRYSTALS.batch) this.refill(CRYSTALS.batch - paid)
    }
    if (this.time >= this.nextWeightedTime) {
      const weighted = this.orbs.filter(o => !isScheduled(o.kind)).length
      this.addOrbs(Math.min(ORBS.batch, ORBS.cap - weighted))
      this.scheduleWeightedOrbs()
    }
    this.refillScheduledOrbs()
    this.history.update(this.tick,this.actors,this.events)
  }

  sight(actor:Actor,charge:number,camera?:Vec3) {
    const plane = camera && isFullCharge(charge) ? (eye:Vec3, target:Vec3)=>{
      for (const plate of this.chimes.plates)
        if (distanceSq(plate,target)<.56**2 && Math.abs(target.y-plate.y)<.49)return
      return gemPlane(this.crystals,actor,eye,target,this.time)
    } : undefined
    return aim(this.maze,actor,this.actors,charge,camera,plane)
  }

  private control(actor: Actor, command?: Command) {
    if (!command) {
      if (this.duelArms) cancelDraw(actor)
      this.move(actor,zero)
      return
    }
    actor.yaw = command.yaw
    actor.pitch = command.pitch
    const isAssassin = actor.role === 'assassin'
    const slashed = isAssassin ? updateMelee(actor, command) : false
    const charge = isAssassin ? null : updateBow(actor, command)
    if (plant(this.maze,actor,command)) {
      this.events.push({ type: 'evade', actor: actor.id, yaw: actor.stepYaw, x: actor.x, y: actor.y, z: actor.z })
    }
    const jumped = jump(actor,command)
    this.move(actor,command.move,jumped)
    if (slashed) {
      openGuard(actor,command)
      const side = this.nextSlashSide[actor.id] as -1 | 1
      this.nextSlashSide[actor.id] = -side
      this.pendingSlashes.push({ attackerId: actor.id, yaw: actor.yaw, side })
      return
    }
    if (charge === null) return
    const start = muzzle(actor)
    const camera = this.duelArms
      ? cameraPose(this.maze, actor, this.duelArms[actor.id], STEP)
      : command.camera?.(actor)
    const { velocity } = this.sight(actor,charge,camera)
    if (this.arrows.length >= ARROW_CAP) this.arrows.shift()
    const charged = isFullCharge(charge)
    this.arrows.push({
      id: this.nextId++, owner: actor.id, damage: attackDamage(actor, charge),
      claw: actor.claw, charged, ...start, velocity, age: 0, life: actor.deaths,
    })
    this.events.push({ type: 'shot', actor: actor.id, ...start, shotSpeed: Math.hypot(velocity.x, velocity.y, velocity.z) })
  }

  private move(actor:Actor, intent:Vec2, jumped = false) {
    const delta=displacement(actor,intent,moveSpeed(actor))
    const sweep = actor.stepCooldown && !actor.stagger && stepIndex(actor) >= 0 ? stepDestination : moveCircle
    const pos = sweep(this.maze,actor,delta,actor.radius)
    actor.vx=(pos.x-actor.x)/STEP
    actor.vz=(pos.z-actor.z)/STEP
    actor.x=pos.x
    actor.z=pos.z
    if (actor.stepCooldown) {
      const kick = this.wallSteps[actor.id].afterMove(this.maze, actor, intent, jumped)
      if (kick) this.events.push(kick)
    }
  }

  private resolveSlashes() {
    if (!this.pendingSlashes.length) return
    // Decide all committed cuts on the same post-movement, post-pickup
    // snapshot. Death resets the claw, so capture damage before any hit.
    const strikes = this.pendingSlashes.map(slash => {
      const attacker = this.actors[slash.attackerId]
      const cut: GameEvent = {
        type: 'slash', actor: attacker.id, x: attacker.x, z: attacker.z, yaw: slash.yaw, side: slash.side,
      }
      this.events.push(cut)
      const plate = this.chimes.slash(cut)
      if (plate) this.ring(plate, attacker.id)
      return { attacker, targets: meleeTargets(this.maze, attacker, this.actors), amount: attackDamage(attacker) }
    })
    for (const { attacker, targets, amount } of strikes) {
      for (const victim of targets) {
        // Put sparks, reflected light and the impact sound on the near
        // surface of the struck capsule, facing the source of the blow.
        const dx = attacker.x - victim.x
        const dz = attacker.z - victim.z
        const reach = victim.radius / Math.max(victim.radius, Math.hypot(dx, dz))
        this.applyHit(attacker.id, amount, victim, {
          x: victim.x + dx * reach, y: victim.y + victim.height * 0.55, z: victim.z + dz * reach,
        })
      }
    }
    this.pendingSlashes.length = 0
  }

  private separate() {
    // A second pass is only necessary in a crowd. A single isolated pair
    // separates exactly, including a runner pushing a rival against stone.
    for (let pass = 0; pass < 3; pass++) {
      let contacts = 0
      for (const a of this.actors) {
        if (a.hp <= 0) continue
        for (let i = a.id + 1; i < this.actors.length; i++) {
          const b = this.actors[i]
          if (b.hp <= 0 || a.y >= b.y + b.height || b.y >= a.y + a.height) continue
          const d2 = distanceSq(a, b), min = a.radius + b.radius
          if (d2 >= min * min - 1e-10) continue
          contacts++
          const d = Math.sqrt(d2)
          const x = d ? (a.x - b.x) / d : 1
          const z = d ? (a.z - b.z) / d : 0
          const share = (min - d) * 0.5
          const left = this.pushApart(a, x, z, share)
          const right = this.pushApart(b, -x, -z, share)
          if (left > 1e-6) this.pushApart(b, -x, -z, left)
          if (right > 1e-6) this.pushApart(a, x, z, right)
        }
      }
      if (contacts < 2) break
    }
  }

  private pushApart(a: Actor, nx: number, nz: number, distance: number) {
    const pos = moveCircle(this.maze, a, { x: nx * distance, z: nz * distance }, a.radius)
    const dx = pos.x - a.x, dz = pos.z - a.z
    // Foot plants, sound, cloth and AI lead all consume actual velocity.
    a.vx += dx / STEP
    a.vz += dz / STEP
    a.x = pos.x
    a.z = pos.z
    return distance - dx * nx - dz * nz
  }

  private flyArrows() {
    let count = 0
    for (const arrow of this.arrows) {
      const v = arrow.velocity
      const next = {
        x: arrow.x + v.x * STEP,
        y: arrow.y + v.y * STEP - GRAVITY * STEP * STEP / 2,
        z: arrow.z + v.z * STEP,
      }
      arrow.age += STEP
      v.y -= GRAVITY * STEP
      if (next.y >= WALL_HEIGHT) {
        this.ledger.overWall++
        continue
      }
      const obstacle = sweep(this.maze, arrow, next, this.actors, arrow.owner)
      const wave = this.chimes.intercept(arrow,next,this.tick,obstacle?.point)
      const hit = wave ? { point:wave.point, actor:undefined } : obstacle
      if (arrow.charged) resonate(this.maze,this.crystals,arrow,hit?.point??next,this.actors[arrow.owner],this.time)
      if (hit) {
        const eventIndex=this.events.length
        if (wave) {
          this.events.push({type:'shatter', actor:arrow.owner, source:wave.caller,
            ...wave.point, incoming:v, plaza:wave.plaza})
        } else if (hit.actor) {
          const reflected = deflect(arrow, hit.actor, hit.point)
          if (reflected) {
            hit.actor.parry=0
            this.events.push({type:'deflect',actor:hit.actor.id,source:arrow.owner,...hit.point,incoming:v})
            this.arrows[count++]={
              id:this.nextId++,owner:hit.actor.id,...hit.point,velocity:reflected,returned:true,
              age:0,damage:1,
            }
          } else this.applyHit(arrow.owner, arrow.damage, hit.actor, hit.point, arrow.charged, v, arrow)
        } else {
          const plate = this.chimes.impact(hit.point)
          if (plate && this.ring(plate, arrow.owner)) {
            // Keep the actual point, even for an off-centre hit. Only
            // the bell itself is public, never the shooter's position.
            Object.assign(this.events[eventIndex],{hit:hit.point,incoming:v})
          } else {
            this.events.push({type:'impact',actor:arrow.owner,...hit.point,incoming:v,plaza:plate?.plaza})
          }
        }
        // Store the last partial arc for the renderer. At 1/8 speed the
        // gap between a final shot sample and its contact lasts eight
        // output frames. Only one event owns the arrow, even on a kill.
        if (eventIndex < this.events.length) {
          const dx=next.x-arrow.x,dy=next.y-arrow.y,dz=next.z-arrow.z
          const l2=dx*dx+dy*dy+dz*dz
          const part=l2>1e-12?((hit.point.x-arrow.x)*dx+(hit.point.y-arrow.y)*dy+
            (hit.point.z-arrow.z)*dz)/l2:0
          this.events[eventIndex].flight={...arrow,...next,velocity:{...v}}
          for(let j=eventIndex;j<this.events.length;j++)this.events[j].arrival=part
        }
      } else if (arrow.age < ARROW_TTL - 1e-9) {
        Object.assign(arrow, next)
        this.arrows[count++] = arrow
      }
    }
    this.arrows.length = count
  }

  // Release the next allotment of three into the open, for either side to
  // contest. At the natural cap relocate only idle, out-of-sight crystals.
  // Never move an item away from an approaching or watching player.
  private ring(plate: Gong, actor: number) {
    if (!this.chimes.available(plate.plaza, this.tick)) return false
    const natural = this.crystals.filter(c => c.natural)
    const reserve = natural.length > CRYSTALS.cap - CRYSTALS.batch
      ? natural.filter(c => !c.pull && !this.sprays.has(c.id) && this.actors.every(a =>
        !a.hp || (distanceSq(a,c) > 36 && (distanceSq(a,c) > VISION**2 || !hasLineOfSight(this.maze,a,c)))))
      : []
    const { x, z, yaw, plaza } = plate
    const start = { x: x + Math.sin(yaw) * .18, z: z + Math.cos(yaw) * .18 }
    const square = center(this.maze.plazas[plaza])
    let value = 0
    for (const side of [0, -1, 1]) {
      let crystal: Crystal
      if (natural.length + value < CRYSTALS.cap) {
        crystal = { ...start, id: this.nextId++, natural: true, value: 1, age: 0, chime: true }
        this.crystals.push(crystal)
        this.ledger.natural++
        this.advanced++
      } else {
        const hidden = reserve.pop()
        if (!hidden) break
        crystal = Object.assign(hidden, start, { age: 0, chime: true as const })
      }
      const d = side ? -1.26 : 1.42
      const delta = {
        x: square.x + Math.sin(yaw)*d + Math.cos(yaw)*side*2.12 - start.x,
        z: square.z + Math.cos(yaw)*d - Math.sin(yaw)*side*2.12 - start.z,
      }
      this.sprays.set(crystal.id, { start, delta })
      value++
    }
    const event: GameEvent = { type: 'chime', actor, ...plate, value }
    this.chimes.hear(event, this.tick)
    this.events.push(event)
    return true
  }

  private applyHit(sourceId: number, amount: number, victim: Actor, hit: Vec3, charged = false, incoming?: Vec3, arrow?: Arrow) {
    const armor = victim.armor
    const dealt = damage(victim, amount)
    if (!dealt) return
    const { id, x, z, xp } = victim
    const target = { actor: id, source: sourceId, value: dealt, x, z, ...(arrow?.returned?{returned:true}:{}) }
    if (charged && incoming && victim.hp && armor-victim.armor<dealt) {
      checkCharge(victim,armor-victim.armor,dealt,incoming)
      cancelDraw(victim)
      victim.cooldown=Math.max(.19,victim.cooldown)
    }
    this.events.push({
      type: 'hurt', ...target, hit, incoming, lethal: victim.hp <= 0,
      armorLost: armor - victim.armor, armorBroken: !!armor && !victim.armor,
      ...(charged ? { charged: true } : {}),
    })
    if (victim.hp > 0) return
    this.actors[sourceId].kills++
    this.events.push({ type: 'kill', ...target })
    const total = dropValue(xp)
    // Death destroys the non-dropped part of earned XP. Only a kill at base XP mints XP.
    const balance = LEVELS[0] + total - xp
    this.ledger.minted += Math.max(balance, 0)
    this.ledger.lost += Math.max(-balance, 0)
    for (const value of splitDrop(total)) {
      const angle = this.dropRng() * Math.PI * 2
      const radius = Math.sqrt(this.dropRng()) * 1.5
      const delta = { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius }
      const shard = { x, z, value, id: this.nextId++, natural: false, age: 0 }
      this.sprays.set(shard.id, { start: { x, z }, delta })
      this.crystals.push(shard)
    }
    die(victim, this.time)
  }

  private credit(actor: Actor, value: number, crystal?: Crystal) {
    const oldLevel = actor.level
    Object.assign(actor, statsFor(actor.xp + value, actor.role))
    actor.scoreTime = this.time
    const event = { actor: actor.id, x: actor.x, z: actor.z, value }
    this.events.push({ type: 'xp', ...event, crystal })
    if (actor.level > oldLevel) {
      actor.hp = actor.maxHp
      Object.assign(actor, moveCircle(this.maze, actor, zero, actor.radius))
      this.events.push({ type: 'level', ...event, value: actor.level })
    }
  }

  private addNatural(pos: Vec2) {
    this.crystals.push({ ...pos, id: this.nextId++, value: 1, natural: true, age: 0 })
    this.ledger.natural++
  }

  private refill(batch: number) {
    const occupied = new Set<number>()
    let natural = 0
    for (const c of this.crystals) {
      if (c.natural) natural++
      occupied.add(cell(c))
    }
    for (const o of this.orbs) occupied.add(cell(o))
    for (const a of this.actors) occupied.add(cell(a))
    const free = this.maze.open.filter(i => !occupied.has(i))
    const count = Math.min(batch, CRYSTALS.cap - natural, free.length)
    for (let n = 0; n < count; n++) {
      const idx = Math.floor(this.crystalRng() * free.length)
      const pos = center(free[idx])
      free[idx] = free[free.length - 1]
      free.pop()
      pos.x += (this.crystalRng() - 0.5) * CELL * 0.6
      pos.z += (this.crystalRng() - 0.5) * CELL * 0.6
      this.addNatural(pos)
    }
  }

  // Hash the smaller set (living actors) into every cell touched by its pickup disk.
  // Each moving crystal then needs only its own cell, with exact distance and LOS checks.
  private indexMagnets() {
    for (const bucket of this.activeBuckets) bucket.length = 0
    this.activeBuckets.length = 0
    for (const a of this.actors) {
      if (!a.hp) continue
      const x1 = Math.floor((a.x + MAGNET) / CELL)
      const z1 = Math.floor((a.z + MAGNET) / CELL)
      for (let z = Math.floor((a.z - MAGNET) / CELL); z <= z1; z++) {
        for (let x = Math.floor((a.x - MAGNET) / CELL); x <= x1; x++) {
          const bucket = this.magnets[z * SIZE + x]
          if (!bucket.length) this.activeBuckets.push(bucket)
          bucket.push(a)
        }
      }
    }
  }

  private collectCrystals() {
    this.indexMagnets()
    let count = 0
    for (const c of this.crystals) {
      c.age += STEP
      if (!c.natural && c.age >= CRYSTALS.ttl - 1e-9) {
        this.ledger.expired += c.value
        continue
      }
      const delay = c.chime ? chimeFlight : DROP_DELAY
      if ((!c.natural || c.chime) && c.age < delay + STEP) {
        const spray = this.sprays.get(c.id)
        if (spray) {
          const t = Math.min(c.age / delay, 1)
          const delta = { x: spray.delta.x * t, z: spray.delta.z * t }
          Object.assign(c, moveCircle(this.maze, spray.start, delta, 0.12))
        }
        if (c.age < delay - 1e-9) {
          this.crystals[count++] = c
          continue
        }
        this.sprays.delete(c.id)
      }
      let owner: Actor | undefined
      let closest = MAGNET * MAGNET
      for (const actor of this.magnets[cell(c)]) {
        const d2 = distanceSq(c, actor)
        if (d2 > closest || !hasLineOfSight(this.maze, c, actor)) continue
        owner = actor
        closest = d2
      }
      if(c.pull) {
        const archer=recallTarget(c,this.maze,this.actors,this.time)
        if(owner && owner!==archer)c.pull=undefined
        if(!owner && archer) {
          owner=archer
          closest=distanceSq(owner,c)
        }
      }
      if (owner) {
        const dist = Math.sqrt(closest)
        const speed = c.pull ? 19.5 : owner.role === 'assassin' ? Math.max(CRYSTALS.speed, moveSpeed(owner) + 4) : CRYSTALS.speed
        const step = STEP * speed
        if (dist - step < 0.5) {
          this.credit(owner, c.value, c)
          continue
        }
        c.x += (owner.x - c.x) * step / dist
        c.z += (owner.z - c.z) * step / dist
      }
      this.crystals[count++] = c
    }
    this.crystals.length = count
  }

  private placeWeightedOrb(index: number) {
    let roll = this.weightedRng() * POWER_WEIGHT_TOTAL
    const kind = WEIGHTED_KINDS.find(k => (roll -= POWERS[k].weight) < 0) ?? WEIGHTED_KINDS.at(-1)!
    this.orbs.push({ id: this.nextId++, kind, ...center(index) })
  }

  private scheduleWeightedOrbs() {
    this.nextWeightedTime = this.time + ORBS.min + this.weightedRng() * (ORBS.max - ORBS.min)
  }

  // Tick zero fills every pool. Pickups never reset the fixed match-clock deadlines.
  private refillScheduledOrbs() {
    for (const kind of SCHEDULED_KINDS) {
      const { interval, cap } = SCHEDULED_ORBS[kind]
      if (this.tick % Math.round(interval / STEP) !== 0) continue
      const remaining = this.orbs.filter(o => o.kind === kind).length
      this.addOrbs(cap - remaining, kind)
    }
  }

  private addOrbs(count: number, scheduled?: ScheduledPower) {
    if (count <= 0) return
    const occupied = new Set(this.crystals.map(cell))
    for (const a of this.actors) if (a.hp) occupied.add(cell(a))
    const open = this.maze.open
    const random = !scheduled ? this.weightedRng : isHealing(scheduled) ? this.healingRng : this.timedRng
    for (let n = 0; n < count; n++) {
      // Each scheduled supply draws from the whole map without advancing the weighted rotation.
      const zone = scheduled ? open : this.orbZones[this.nextOrbZone++ % this.orbZones.length]
      const nearest = distances(this.maze, this.orbs.map(cell))
      const freeSites = (cells: number[], gap: number) =>
        cells.filter(i => !occupied.has(i) && nearest[i] >= gap * CELL)
      let free = freeSites(zone, 3)
      if (!free.length && zone !== open) free = freeSites(open, 3)
      // In a crowded maze relax the spacing, but never place two pickups in the same cell.
      if (!free.length) free = freeSites(open, 2)
      if (!free.length) free = freeSites(open, 1)
      if (!free.length) return
      const index = free[Math.floor(random() * free.length)]
      if (scheduled) this.orbs.push({ id: this.nextId++, kind: scheduled, ...center(index) })
      else this.placeWeightedOrb(index)
    }
  }

  private collectOrbs() {
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i]
      const actor = this.actors.find(a => a.hp > 0 &&
        distanceSq(a, orb) <= (a.radius + 0.55) ** 2 && hasLineOfSight(this.maze, a, orb))
      if (!actor) continue
      const value = applyPower(actor, orb.kind)
      this.events.push({ type: 'power', actor: actor.id, x: orb.x, z: orb.z, power: orb.kind, value })
      if (value) {
        this.ledger.converted += value
        this.credit(actor, value)
      }
      this.orbs.splice(i, 1)
    }
  }
}
