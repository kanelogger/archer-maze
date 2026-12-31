import { Vector4 } from '@babylonjs/core/Maths/math.vector'
import type { Scene } from '@babylonjs/core/scene'
import { expect, it } from 'vitest'
import { eclipseAt, lunarShadow, midEclipse, obscured, shadowRadius } from '../scene/Eclipse'

it('measures the lit area of the moon across both tangencies and the full transit', () => {
  expect(obscured(shadowRadius+1)).toBe(0)
  expect(obscured(shadowRadius-1)).toBe(1)
  // Check the analytic two-circle lens against numerical integration of
  // the shorter overlapping vertical chord. No sampling in a live frame.
  for (const d of [1.31,1.58,1.79,2.3,2.58,3.09,3.21,3.59]) {
    let sum=0
    const dx=1/5000
    for(let i=0;i<10000;i++) {
      const x=(i+.5)*dx-1
      sum+=2*dx*Math.sqrt(Math.max(0,Math.min(1-x*x,shadowRadius**2-(x-d)**2)))
    }
    expect(obscured(d)).toBeCloseTo(sum/Math.PI,5)
  }
})

it('travels continuously and identically from either end of a match or a replay seek', () => {
  const v=new Vector4()
  expect(eclipseAt(0,v)).toBe(v)
  expect(v.z).toBe(0)
  expect(v.w).toBe(0)
  let prev=0
  for(let s=180;s<=midEclipse;s+=.125) {
    const phase=eclipseAt(s,v)
    const exit=eclipseAt(midEclipse*2-s)
    expect(phase.z).toBeCloseTo(exit.z,10)
    expect(phase.z).toBeGreaterThanOrEqual(prev)
    expect(phase.z-prev).toBeLessThan(.007)
    expect(phase.w).toBeGreaterThanOrEqual(phase.z)
    prev=phase.z
  }
  expect(v.z).toBe(1)
  expect(eclipseAt(300).w).toBe(0)
  const a={} as Scene,b={} as Scene
  eclipseAt(midEclipse,lunarShadow(a))
  expect(lunarShadow(b).z).toBe(0)
  expect(lunarShadow(a).z).toBe(1)
})
