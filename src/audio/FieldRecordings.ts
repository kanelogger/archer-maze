import { STEP } from '../config/balance'
import { clamp, rng } from '../core/math'
import { lightning } from '../core/Weather'
import type { Actor } from '../core/types'
import { media } from '../media'

// Offsets are in source seconds. Decode once at the device rate, so a
// partial download never incurs work in the middle of a foot contact.
export const water = ['wet0', 'wet1', 'wet2', 'wet3'] as const
export const woodHits = ['oak0', 'oak1', 'oak2', 'oak3'] as const
const cloak = ['wool0', 'wool1', 'wool2', 'wool3'] as const
const breathing = ['breathe0', 'breathe1', 'breathe2', 'breathe3'] as const
export type FieldCue = typeof water[number] | typeof cloak[number] | typeof breathing[number]
  | 'shower' | 'thunder' | 'toll' | 'wings' | 'raven'
  | 'spout' | 'split' | 'shieldKnock' | 'waterRush'
  | typeof woodHits[number] | 'tap' | 'dropRight' | 'dropLeft'

const takes: Record<'movement' | 'valley' | 'fall' | 'cistern', [FieldCue, number, number][]> = {
  cistern: [
    ['spout', 0, 7.2], ['split', 7.2, .54], ['shieldKnock', 7.74, .42], ['waterRush', 8.16, 1.55],
  ],
  fall: [
    ...woodHits.map((s,i):[FieldCue,number,number]=>[s,i*.375,.375]),
    ['tap',1.5,.3], ['dropRight',1.8,.55], ['dropLeft',2.35,.89],
  ],
  movement: [
    ...water.map((s, i): [FieldCue, number, number] => [s, i * .48, .48]),
    ...cloak.map((s, i): [FieldCue, number, number] => [s, 1.92 + i * .60, .60]),
    ...breathing.map((s, i): [FieldCue, number, number] => [s, 4.32 + i * .64, .64]),
  ],
  valley: [['toll', 0, 4.8], ['thunder', 4.8, 5.6], ['wings', 10.4, 1.96], ['raven', 12.36, 1.36]],
}

export async function loadField(
  ctx: AudioContext,
  bank: keyof typeof takes | 'shower',
  receive: (name: FieldCue, sample: AudioBuffer) => void,
) {
  try {
    const response = await fetch(media('/foley/' + bank + '.wav'))
    if (!response.ok) return
    const source = await ctx.decodeAudioData(await response.arrayBuffer())
    if (bank === 'shower') {
      if (source.duration > 8) receive('shower', source)
      return
    }
    const pcm = source.getChannelData(0)
    for (const [key, time, length] of takes[bank]) {
      const offset = Math.round(ctx.sampleRate * time)
      const end = Math.round(ctx.sampleRate * (time + length))
      if (end > pcm.length + 1) return
      const clip = ctx.createBuffer(1, end - offset, ctx.sampleRate)
      clip.getChannelData(0).set(pcm.subarray(offset, end))
      receive(key, clip)
    }
  } catch {
    // Optional recordings. All gameplay signals have a procedural source.
  }
}

export function thunderAt(tick: number) {
  return lightning.find(b => tick === Math.round((b.time + b.range / 343) / STEP))
}

export type MovementCue = { sample: FieldCue; gain: number; rate: number }

/** Breathing is a slow envelope, strap and sleeve noise a fast one.
 * Keep both out of the attack transient. Reversal is measured from
 * velocity vectors, so strafing around a corner carries audible weight. */
export class Exertion {
  private random = rng(0xa3c17)
  private lastX = 0
  private lastZ = 0
  private energy = 0
  private nextBreath = 1.36
  private nextCuff = .25
  private breath = 0
  private rustle = 0
  private held = false
  private strained = false

  step(p: Actor, t: number): MovementCue | undefined {
    if (!p.hp) {
      this.energy = this.lastX = this.lastZ = 0
      this.held = this.strained = false
      this.nextBreath = t + 1.34
      return
    }
    const pace = clamp(Math.hypot(p.vx, p.vz) / 8.6, 0, 1.18)
    const change = Math.min(1, Math.hypot(p.vx - this.lastX, p.vz - this.lastZ) / 7)
    this.lastX = p.vx
    this.lastZ = p.vz
    const effort = Math.min(1.2, pace + (p.hp <= 2 ? .36 : 0))
    this.energy += (effort - this.energy) * (1 - Math.exp(-STEP / (effort > this.energy ? 3.4 : 5.4)))
    if (this.held && !p.charging && this.strained) {
      this.nextBreath = Math.max(t + .19, Math.min(this.nextBreath, t + .32))
    }
    this.held = p.charging
    this.strained = p.charge > .43
    if (t >= this.nextBreath && !this.held) {
      this.breath = (this.breath + 1 + Math.floor(this.random() * 3)) % 4
      this.nextBreath = t + 3.6 / (1 + 1.73 * this.energy) + this.random() * .48
      // Make breathing perceptible after a run. At rest leave the wind clear.
      return { sample: breathing[this.breath], gain: .015 + .151 * this.energy,
        rate: .85 + .11 * this.random() + .10 * this.energy }
    }
    if (t >= this.nextCuff && (change > .33 || (pace > .3 && t > this.nextCuff + .63))) {
      this.rustle = (this.rustle + 1 + Math.floor(this.random() * 3)) % 4
      this.nextCuff = t + .41 + .31 * this.random()
      return { sample: cloak[this.rustle], gain: .041 + .044 * pace + .054 * change,
        rate: .86 + this.random() * .35 }
    }
  }
}
