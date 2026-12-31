import { expect, it } from 'vitest'
import { FramePacing, QUALITY_PROFILES, detectTier, lowerTier, qualityProfile, type QualityTier } from '../scene/Quality'

it('maps renderer families to appropriate quality tiers', () => {
  expect(detectTier('ANGLE (Intel, Intel(R) UHD Graphics 750, OpenGL 4.5)')).toBe('performance')
  expect(detectTier('ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 SUPER)')).toBe('high')
  expect(detectTier('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))')).toBe('performance')
  expect(detectTier('Unknown GPU')).toBe('balanced')
})

it('honours explicit modes and steps auto profiles down one tier at a time', () => {
  expect(qualityProfile('auto', 'Intel(R) UHD Graphics 750')).toEqual(QUALITY_PROFILES.performance)
  expect(qualityProfile('high', 'Intel(R) UHD Graphics 750')).toEqual(QUALITY_PROFILES.high)
  expect(lowerTier('high')).toBe('balanced')
  expect(lowerTier('balanced')).toBe('performance')
  expect(lowerTier('performance')).toBeUndefined()
})

it('measures real presentation intervals and waits for three slow seconds per tier', () => {
  const pacing = new FramePacing()
  let clock = 54000
  const step = (tier: QualityTier) => {
    expect(pacing.sample(clock, tier)).toBeUndefined()
    for (let i = 1; i < 120; i++) expect(pacing.sample(clock += 25, tier)).toBeUndefined()
    return pacing.sample(clock += 25, tier)
  }
  expect(step('high')).toBe('balanced')
  expect(pacing.fps).toBe(40)
  clock += 420 // changing targets and compiling new shaders
  expect(step('balanced')).toBe('performance')
  expect(pacing.fps).toBe(40)
  expect(step('performance')).toBeUndefined()
})

it('excludes one-off stalls from automatic decisions while retaining the actual FPS', () => {
  const pacing = new FramePacing()
  let clock = 0
  const sample = (ms: number) => expect(pacing.sample(clock += ms, 'high')).toBeUndefined()
  sample(0)
  for (let i = 0; i < 6; i++) {
    sample(400)
    for (let j = 0; j < 30; j++) sample(20)
    expect(pacing.fps).toBe(31)
  }
  // A healthy window or a paused/menu interval invalidates the slow history.
  for (let i = 0; i < 80; i++) sample(25)
  for (let i = 0; i < 100; i++) sample(10)
  for (let i = 0; i < 80; i++) sample(25)
  pacing.reset()
  sample(60000)
  expect(pacing.fps).toBe(0)
  for (let i = 0; i < 80; i++) sample(25)
  expect(pacing.fps).toBe(40)
})

it('keeps genuine 45 Hz playback at its chosen tier despite fractional frame intervals', () => {
  for (const rounded of [true, false]) {
    const pacing = new FramePacing()
    let time = 0
    for (let i = 0; i < 450; i++) {
      time += 1000 / 45
      const stamp = rounded ? Math.round(time * 10) / 10 : time
      expect(pacing.sample(stamp, 'high')).toBeUndefined()
    }
    expect(pacing.fps).toBeCloseTo(45, 1)
  }
})

it('reserves supersampling for explicit use and honours both the pixel and hardware budgets',async()=>{
  const {fitQuality}=await import('../scene/Quality')
  const ultra=qualityProfile('ultra')
  expect(ultra.tier).toBe('ultra')
  expect(lowerTier('ultra')).toBe('high')
  expect(fitQuality(ultra,1920,1080)).toBe(ultra)
  expect(fitQuality(ultra,1920,1080).renderScale).toBe(1.125)
  expect(fitQuality(ultra,3840,2160).renderScale).toBe(1)
  expect(fitQuality(ultra,1080,1920,2048)).toMatchObject({shadowSize:2048,renderScale:2048/1920})
  expect(fitQuality(ultra,1920,1080,1536)).toBe(QUALITY_PROFILES.high)
  expect(fitQuality(ultra,5120,2880,16384).renderScale).toBe(1)
  expect(fitQuality(ultra,5120,1440,4096).renderScale).toBe(.8)
  for(const [w,h] of [[1440,900],[3440,1440],[2160,3840],[3000,2400]]){
    const scale=fitQuality(ultra,w,h).renderScale
    expect(Math.max(w,h)*scale).toBeLessThanOrEqual(4096)
    expect(w*h*scale*scale).toBeLessThanOrEqual(3840*2160+1e-7)
  }
  expect(fitQuality(QUALITY_PROFILES.balanced,1920,1080)).toBe(QUALITY_PROFILES.balanced)
})
