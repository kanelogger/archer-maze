import { GRAVITY, JUMP_GRAVITY, JUMP_HEIGHT, STEP, WALL_HEIGHT } from '../config/balance'
import { maxPitch, moveCircle } from './collision'
import { clamp, forward } from './math'
import type { Actor, Arrow, Command, Maze, Vec2, Vec3 } from './types'

export const stepCooldown = 3.2
export const stepTicks = 13
export const pushTicks = 10
const parryTicks = 7
export const stepLength = 2.83
export const jumpSpeed = Math.sqrt(2 * JUMP_GRAVITY * JUMP_HEIGHT)

// Space launches the actor vertically only. Horizontal collision still runs
// against the full-height wall grid, so the archer's head can rise above
// wall height without ever crossing a wall.
export function jump(p: Actor, cmd: Command) {
  if (!cmd.jump || !p.hp || p.y > 0 || p.vy !== 0 || (p.stagger ?? 0) > STEP * 6) return false
  p.vy = jumpSpeed
  return true
}

export function airborne(p: Actor) {
  if (!p.y && !p.vy) return
  p.vy -= JUMP_GRAVITY * STEP
  p.y += p.vy * STEP
  if (p.y <= 0) {
    p.y = 0
    p.vy = 0
  }
}

// Integrate a smooth burst over fixed ticks, including the first tick.
// Position, gameplay velocity, cloth and the LAN prediction share the same
// curve. A burst has no invincibility frames and consumes no weapon input.
function impulse(u: number) {
  return u - .43*Math.sin(2*Math.PI*u)/(2*Math.PI) + .10*u*(1-u)
}
export function strideAt(tick: number) {
  if(tick<0 || tick>=stepTicks)return 0
  return stepLength*(impulse((tick+1)/stepTicks)-impulse(tick/stepTicks))
}

// Readiness is independent of whether a wall blocks the chosen direction.
export function stepReady(p: Actor) {
  return !!p.hp && !p.stepCooldown && (p.stagger ?? 0) <= STEP * 6
}

export function plant(maze:Maze,p: Actor,cmd:Command) {
  if(!cmd.evade || !stepReady(p))return false
  const {x,z}=cmd.move
  const length=Math.hypot(x,z)
  const yaw=length>.001?Math.atan2(x,z):p.yaw+Math.PI
  const dir=forward(yaw)
  const test=moveCircle(maze,p,{x:dir.x*.44,z:dir.z*.44},p.radius)
  if(Math.hypot(test.x-p.x,test.z-p.z)<.14)return false
  p.stepCooldown=stepCooldown
  p.stepYaw=yaw
  return true
}

export function displacement(p:Actor,move:Vec2,speed:number,seconds=STEP) {
  const k=Math.round((stepCooldown-(p.stepCooldown||0))/STEP)
  const surge=strideAt(k)
  const factor=seconds/STEP
  const d=speed*seconds/Math.max(1,Math.hypot(move.x,move.z))
  let x=surge ? Math.sin(p.stepYaw!)*surge*factor : d*move.x
  let z=surge ? Math.cos(p.stepYaw!)*surge*factor : d*move.z
  if(p.stagger){
    const u=Math.min(1,p.stagger/(pushTicks*STEP))
    const next=Math.max(0,u-seconds/(pushTicks*STEP))
    const recoil=(u*u-next*next)*.67/Math.sqrt(p.scale)
    x+=recoil*Math.sin(p.staggerYaw!)
    z+=recoil*Math.cos(p.staggerYaw!)
  }
  return {x,z}
}

export function checkCharge(p:Actor,armourLost:number,dealt:number,velocity:Vec3) {
  if (!p.hp || armourLost>=dealt || p.stagger)return
  // Timers advance before the next movement step.
  p.stagger=STEP*(pushTicks+1)
  p.staggerYaw=Math.atan2(velocity.x,velocity.z)
  if (p.stepCooldown) p.stepCooldown=Math.min(p.stepCooldown,stepCooldown-stepTicks*STEP)
}

export function openGuard(p:Actor,cmd:Command) {
  // Holding to auto-chain is still useful for offence. A redirection
  // needs a deliberately timed new press, and catches only one shaft.
  p.parry=cmd.pressed ? parryTicks*STEP : 0
}

export function deflect(a:Arrow,p:Actor,contact:Vec3) {
  if(p.role!=='assassin'||!p.parry||a.returned||!p.hp||p.invulnerable)return
  const v=a.velocity
  const speed=Math.hypot(v.x,v.y,v.z)
  if(speed<=.01 || contact.y-p.y<.28 || contact.y-p.y>p.height+.04)return
  const dir=forward(p.yaw)
  const across=(contact.x-p.x)*dir.z-(contact.z-p.z)*dir.x
  const front=(contact.x-p.x)*dir.x+(contact.z-p.z)*dir.z
  const facing=-(v.x*dir.x+v.z*dir.z)
  if(front<Math.abs(across)*.49||facing<speed*.42)return
  // Reflection across the actual facing plane. A glancing blow goes
  // sideways, and the shooter can sidestep. Never home in on a target.
  const x=v.x+2*facing*dir.x, z=v.z+2*facing*dir.z
  const azimuth=Math.atan2(x,z)
  const out=speed*.78
  const vertical=clamp(-.24*v.y+.6*GRAVITY*STEP,-out*.11,out*Math.sin(maxPitch(out,contact.y)))
  const flat=Math.sqrt(Math.max(0,out*out-vertical*vertical))
  if (contact.y>=WALL_HEIGHT)return
  return {
    x:flat*Math.sin(azimuth),
    y:vertical,
    z:flat*Math.cos(azimuth),
  }
}
