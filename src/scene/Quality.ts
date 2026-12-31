export type QualityMode = 'auto' | 'ultra' | 'high' | 'balanced' | 'performance'
export type QualityTier = Exclude<QualityMode, 'auto'>

export interface QualityProfile {
  readonly tier: QualityTier
  readonly renderScale: number
  readonly shadowSize: number
  readonly shaderQuality: 0 | 1 | 2 | 3
  readonly glowRatio: number
}

export const QUALITY_PROFILES: Record<QualityTier, QualityProfile> = {
  ultra: { tier: 'ultra', renderScale: 1.125, shadowSize: 2304, shaderQuality: 3, glowRatio: .44 },
  high: { tier: 'high', renderScale: 1, shadowSize: 1536, shaderQuality: 2, glowRatio: 0.5 },
  balanced: { tier: 'balanced', renderScale: 0.8, shadowSize: 1024, shaderQuality: 1, glowRatio: 0.42 },
  performance: { tier: 'performance', renderScale: 0.65, shadowSize: 1024, shaderQuality: 0, glowRatio: 0.35 },
}

export const QUALITY_MODES: readonly { value: QualityMode; label: string }[] = [
  { value: 'auto', label: '自动（推荐）' },
  { value: 'ultra', label: '极致（超采样）' },
  { value: 'high', label: '高画质' },
  { value: 'balanced', label: '均衡' },
  { value: 'performance', label: '性能优先' },
]

const RANK: Record<QualityTier, number> = { performance: 0, balanced: 1, high: 2, ultra: 3 }

export function tierRank(tier: QualityTier) {
  return RANK[tier]
}

export function lowerTier(tier: QualityTier): QualityTier | undefined {
  if (tier === 'ultra') return 'high'
  if (tier === 'high') return 'balanced'
  if (tier === 'balanced') return 'performance'
  return undefined
}

/** Supersampling is opt-in. At 4K the output is already dense enough,
 * keep native resolution and spend the extra work on the actual scene.
 * The two ceilings limit extra supersampling. For larger native
 * viewports only a smaller hardware limit can reduce pixel density. */
export function fitQuality(profile:QualityProfile,width:number,height:number,maxTarget=4096):QualityProfile {
  if(profile.tier!=='ultra')return profile
  if(maxTarget<2048)return QUALITY_PROFILES.high
  const w=Math.max(1,width),h=Math.max(1,height)
  const scale=Math.min(profile.renderScale,Math.sqrt(3840*2160/(w*h)),4096/Math.max(w,h))
  const renderScale=Math.min(maxTarget/Math.max(w,h),Math.max(1,scale))
  const shadowSize=Math.min(profile.shadowSize,maxTarget>=2304?2304:2048)
  return renderScale===profile.renderScale&&shadowSize===profile.shadowSize
    ? profile:{...profile,renderScale,shadowSize}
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

/** Measure start-to-start presentation intervals in the active game only.
 * Do not use the simulation delta (capped), the engine's rolling average
 * (includes loading and replay) or its scene/resource diagnostics here. */
export class FramePacing {
  private last?: number
  private count = 0
  private elapsed = 0
  private longest = 0
  private slowWindows = 0
  fps = 0

  reset() {
    this.last = undefined
    this.count = this.elapsed = this.longest = this.slowWindows = this.fps = 0
  }

  sample(now: number, tier: QualityTier): QualityTier | undefined {
    const last = this.last
    this.last = now
    if (last === undefined || now <= last) return
    const ms = now - last
    this.longest = Math.max(this.longest, ms)
    this.elapsed += ms
    this.count++
    if (this.elapsed < 1000 || this.count < 3) return
    // Report every frame. Only the decision ignores the single worst
    // interval, so an isolated resize or compile spike cannot lower detail.
    this.fps = this.count * 1000 / this.elapsed
    // A 45 Hz panel has a repeating 22.222… ms interval. Allow a quarter
    // millisecond per whole window for timestamp quantisation and rounding.
    const slow = this.elapsed - this.longest > (this.count - 1) * 1000 / 45 + .25
    this.count = this.elapsed = this.longest = 0
    this.slowWindows = slow ? this.slowWindows + 1 : 0
    if (this.slowWindows < 3) return
    const next = lowerTier(tier)
    this.slowWindows = 0
    if (next) this.last = undefined
    return next
  }
}
