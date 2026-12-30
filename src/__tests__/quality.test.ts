import { expect, it } from 'vitest'
import { QUALITY_PROFILES, detectTier, lowerTier, qualityProfile } from '../scene/Quality'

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
