export type QualityMode = 'auto' | 'high' | 'balanced' | 'performance'
export type QualityTier = Exclude<QualityMode, 'auto'>

export interface QualityProfile {
  readonly tier: QualityTier
  readonly renderScale: number
  readonly shadowSize: number
  readonly shaderQuality: 0 | 1 | 2
  readonly glowRatio: number
}

export const QUALITY_PROFILES: Record<QualityTier, QualityProfile> = {
  high: { tier: 'high', renderScale: 1, shadowSize: 1536, shaderQuality: 2, glowRatio: 0.5 },
  balanced: { tier: 'balanced', renderScale: 0.8, shadowSize: 1024, shaderQuality: 1, glowRatio: 0.42 },
  performance: { tier: 'performance', renderScale: 0.65, shadowSize: 1024, shaderQuality: 0, glowRatio: 0.35 },
}

export const QUALITY_MODES: readonly { value: QualityMode; label: string }[] = [
  { value: 'auto', label: '自动（推荐）' },
  { value: 'high', label: '高画质' },
  { value: 'balanced', label: '均衡' },
  { value: 'performance', label: '性能优先' },
]

const RANK: Record<QualityTier, number> = { performance: 0, balanced: 1, high: 2 }

export function tierRank(tier: QualityTier) {
  return RANK[tier]
}

export function lowerTier(tier: QualityTier): QualityTier | undefined {
  if (tier === 'high') return 'balanced'
  if (tier === 'balanced') return 'performance'
  return undefined
}

/** Classify the WebGL renderer string reported by the browser. */
export function detectTier(renderer: string): QualityTier {
  const name = renderer.toLowerCase()
  if (/swiftshader|llvmpipe|software|basic render|microsoft basic/.test(name)) return 'performance'
  if (/nvidia|geforce|rtx|gtx|quadro|radeon rx|radeon pro|\brx \d|arc a\d|apple m\d/.test(name)) return 'high'
  if (/uhd|hd graphics|adreno|mali|powervr|iris|intel|radeon|vega/.test(name)) return 'performance'
  return 'balanced'
}

export function qualityProfile(mode: QualityMode, renderer = ''): QualityProfile {
  if (mode !== 'auto') return QUALITY_PROFILES[mode]
  return QUALITY_PROFILES[detectTier(renderer)]
}
