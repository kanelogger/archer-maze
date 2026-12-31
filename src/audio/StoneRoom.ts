import { CELL, SIZE, WALL_HEIGHT } from '../config/balance'
import { hasLineOfSight } from '../core/collision'
import { clamp } from '../core/math'
import { cell } from '../core/maze'
import type { Actor, Maze, Vec2 } from '../core/types'
import { earHeight, type WallPan } from './ListenerMotion'

/** One ledger per room. A source's ended event precedes the end of filtering
 * and wall reflections. The shared sweep only checks the audio clock, so a
 * suspended device can never lose its tail to elapsed wall time. */
export class RoomBranches {
  private readonly routes = new Map<AudioNode[], number>()
  private timer?: ReturnType<typeof setInterval>
  private closing = false

  constructor(private readonly clock: BaseAudioContext) {}

  track() {
    const nodes: AudioNode[] = []
    this.routes.set(nodes, Infinity)
    return nodes
  }

  ended(nodes: AudioNode[]) {
    if (this.closing || !this.routes.has(nodes)) return
    if (!nodes.length) {
      this.routes.delete(nodes)
      return
    }
    // Allow the 490 ms room impulse, the 80 ms delay line and head/filter
    // tails to drain. The common convolver itself stays connected.
    this.routes.set(nodes, this.clock.currentTime + 0.65)
    this.sweep()
    if (this.routes.size && this.timer === undefined) this.timer = setInterval(this.sweep, 200)
  }

  private sweep = () => {
    const now = this.clock.state === 'closed' ? Infinity : this.clock.currentTime
    let waiting = false
    for (const [nodes, until] of this.routes) {
      if (until <= now) {
        for (const node of nodes) node.disconnect()
        this.routes.delete(nodes)
      } else if (until !== Infinity) waiting = true
    }
    if (!waiting) this.cancelTimer()
  }

  private cancelTimer() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  fade() {
    this.closing = true
    this.cancelTimer()
  }

  dispose() {
    this.fade()
    for (const nodes of this.routes.keys()) for (const node of nodes) node.disconnect()
    this.routes.clear()
  }
}

interface Face extends Vec2 {
  distance: number
}
type Source = Vec2 & { y?: number }
const reach = 2 * CELL
export const NEAR_RANGE = 6.5
const axes = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const

/** Sample the four nearest axis-aligned planes in this part of the maze.
 * The same cell can have a short reflection on the left or on the right. */
function faces(maze: Maze, ear: Vec2) {
  const walls: Face[] = []
  const start = cell(ear)
  for (const [x, z] of axes) {
    const step = x + z * SIZE
    const local = (x ? ear.x : ear.z) % CELL
    let distance = step > 0 ? CELL - local : local
    for (let i = start + step; distance < reach; i += step, distance += CELL) {
      if (x && Math.floor(i / SIZE) !== Math.floor(start / SIZE)) break
      if (!maze.walls[i]) continue
      walls.push({ x, z, distance })
      break
    }
  }
  return walls
}

// Drive the diffuse return continuously between an open courtyard and
// a one-cell-wide stone lane. The wind remains on its own unreflected bus.
export function enclosure(maze: Maze, ear: Vec2) {
  let sum = 0
  for (const wall of faces(maze, ear)) sum += (1 - wall.distance / reach) ** 2
  const lane = 2 * (1 - CELL / (2 * reach)) ** 2
  return clamp(sum / lane, 0, 1)
}

// A narrow lane shelters the listener from high leaf noise, but returns
// more of the boot and bow energy. All four sends follow the same opening.
export function soundscape(maze: Maze, ear: Vec2) {
  const shelter = enclosure(maze, ear)
  return {
    wind: 1.47 - 0.58 * shelter,
    cutoff: 690 + 3830 * (1 - shelter),
    wet: 0.18 + 0.35 * shelter,
    floor: 0.26 + 0.28 * shelter,
  }
}

/** Mirror a source across each plane, then verify the intersection actually
 * lands on stone and that both legs are open. No sound bends round corners. */
export function firstReturns(maze: Maze, ear: Actor, source: Source, local: boolean) {
  const dx = source.x - ear.x,
    dz = source.z - ear.z
  const y = earHeight(ear)
  const dy = (source.y ?? 1.15) - y
  const direct = Math.hypot(dx, dy, dz)
  if (direct > NEAR_RANGE || !hasLineOfSight(maze, ear, source)) return []
  const paths = []
  for (const wall of faces(maze, ear)) {
    const d = wall.distance - dx * wall.x - dz * wall.z
    if (d <= 0) continue
    const x = dx + 2 * d * wall.x,
      z = dz + 2 * d * wall.z
    const length = Math.hypot(x, dy, z)
    if (length >= 2 * reach) continue
    const fraction = wall.distance / (wall.distance + d)
    if (y + dy * fraction > WALL_HEIGHT) continue
    const px = ear.x + x * fraction,
      pz = ear.z + z * fraction
    const stone = { x: px + wall.x * 0.001, z: pz + wall.z * 0.001 }
    if (!maze.walls[cell(stone)]) continue
    const face = { x: px - wall.x * 0.001, z: pz - wall.z * 0.001 }
    if (!hasLineOfSight(maze, ear, face) || !hasLineOfSight(maze, source, face)) continue
    // Suppress glancing paths whose arrivals merge with the primary attack.
    const extra = length - direct
    const damping = (1 - (length / (2 * reach)) ** 2) ** 2 / (1 + (length / CELL) ** 2)
    const gain = (local ? 0.21 : 0.09) * damping * clamp(extra / 0.65, 0, 1)
    if (gain < 0.008) continue
    const pan = (Math.cos(ear.yaw) * x - Math.sin(ear.yaw) * z) / length
    paths.push({
      delay: extra / 343,
      gain,
      pan: 0.8 * pan,
      cutoff: 6300 / (1 + length / 9),
      x: (0.8 * x) / length,
      z: (0.8 * z) / length,
    })
  }
  // Limit the total reflection send, including two equidistant side walls.
  const strongest = paths.sort((a, b) => b.gain - a.gain).slice(0, 2)
  const total = strongest.reduce((sum, path) => sum + path.gain, 0)
  const cap = local ? 0.22 : 0.09
  if (total > cap) for (const path of strongest) path.gain *= cap / total
  return strongest
}

// Keep the player's physical contacts distinct from menus and pickups.
// Retain a quiet diffuse bed for the paving. Reflected arrivals also feed
// the room tail. The image is fixed in world axes at emission. Only the
// head-relative pan changes, never the delay or the reflection energy.
export function stoneRoom(ctx: BaseAudioContext, output: GainNode, room: GainNode, echoes: ConvolverNode) {
  if (typeof ctx.createDelay !== 'function' || typeof ctx.createStereoPanner !== 'function') return
  const direct = ctx.createGain()
  const floor = ctx.createGain()
  const boots: StereoPannerNode[] = []
  const stride = ctx.createGain()
  stride.gain.value = Math.SQRT2 // Match the power of the dry mono path.
  stride.connect(direct)
  direct.connect(output)
  direct.connect(floor).connect(echoes)
  return {
    direct,
    floor: floor.gain,
    // Reuse the two dry routes, even at a sprint. The contact still sends
    // its own mono signal to the stone reflections before this subtle pan.
    boot(right: boolean) {
      const i = Number(right)
      if (!boots[i]) {
        const pan = ctx.createStereoPanner()
        pan.pan.value = right ? 0.13 : -0.13
        pan.connect(stride)
        boots[i] = pan
      }
      return boots[i]
    },
    disconnect() {
      for (const boot of boots) boot?.disconnect()
      stride.disconnect()
      direct.disconnect()
      floor.disconnect()
    },
    reflect(
      direct: AudioNode,
      maze: Maze,
      ear: Actor,
      at: Source,
      local: boolean,
      nodes: AudioNode[],
      walls?: WallPan[],
    ) {
      for (const path of firstReturns(maze, ear, at, local)) {
        const delay = ctx.createDelay(0.08)
        // Branch after the dry HRTF, whose processing latency varies by
        // browser. Collapse its stereo image before panning off the wall.
        delay.channelCountMode = 'explicit'
        delay.channelCount = 1
        delay.delayTime.value = path.delay
        const stone = ctx.createBiquadFilter()
        stone.type = 'lowpass'
        stone.frequency.value = Math.min(path.cutoff, 0.45 * ctx.sampleRate)
        stone.Q.value = -4
        const side = ctx.createStereoPanner()
        side.pan.value = path.pan
        walls?.push({ param: side.pan, x: path.x, z: path.z })
        const levelOut = ctx.createGain()
        levelOut.gain.value = path.gain
        direct.connect(delay).connect(stone).connect(side).connect(levelOut).connect(room)
        nodes.push(delay, stone, side, levelOut)
      }
    },
  }
}
