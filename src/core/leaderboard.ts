import { LEVELS, MATCH_TIME } from '../config/balance'
import type { Role } from './types'

export const LEADERBOARD_LIMIT = 10
export const NICKNAME_MAX = 12
export const STORAGE_KEY = 'archer-maze:leaderboard:v1'
export const NICKNAME_KEY = 'archer-maze:nickname'

const API_ENDPOINT = '/api/leaderboard'
const REQUEST_TIMEOUT_MS = 4000
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

export type LeaderboardSource = 'online' | 'local'

export interface LeaderboardEntry {
  id: string
  name: string
  role: Role
  xp: number
  level: number
  kills: number
  deaths: number
  rank: number
  scoreTime: number
  createdAt: string
}

export type LeaderboardCandidate = Omit<LeaderboardEntry, 'id' | 'createdAt'>

export interface LeaderboardResult {
  entries: LeaderboardEntry[]
  source: LeaderboardSource
  error?: string
}

export interface SubmitResult {
  ok: boolean
  accepted: boolean
  placement: number | null
  entryId: string | null
  entries: LeaderboardEntry[]
  source: LeaderboardSource
  error?: string
}

export function expectedLevel(xp: number): number {
  let level = 1
  while (level < LEVELS.length && xp >= LEVELS[level]) level++
  return level
}

export function normalizeNickname(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ')
}

export function validateNickname(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: '请输入有效昵称' }
  if (CONTROL_CHAR_RE.test(raw)) return { ok: false, error: '昵称不能包含换行或控制字符' }
  const normalized = normalizeNickname(raw)
  const length = Array.from(normalized).length
  if (length < 1) return { ok: false, error: '请输入 1–12 个字符的昵称' }
  if (length > NICKNAME_MAX) return { ok: false, error: `昵称最多 ${NICKNAME_MAX} 个字符` }
  return { ok: true, value: normalized }
}

function isValidInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function roundScoreTime(value: number): number {
  return Math.round(value * 100) / 100
}

export function validateCandidate(
  candidate: LeaderboardCandidate,
): { ok: true; value: LeaderboardCandidate } | { ok: false; error: string } {
  const nameResult = validateNickname(candidate.name)
  if (!nameResult.ok) return nameResult
  if (candidate.role !== 'archer' && candidate.role !== 'assassin') {
    return { ok: false, error: '无效的角色类型' }
  }
  if (!isValidInt(candidate.xp, 0, 9999)) return { ok: false, error: '经验值无效' }
  if (!isValidInt(candidate.level, 1, LEVELS.length) || candidate.level !== expectedLevel(candidate.xp)) {
    return { ok: false, error: '等级与经验不匹配' }
  }
  if (!isValidInt(candidate.kills, 0, 500)) return { ok: false, error: '击杀数无效' }
  if (!isValidInt(candidate.deaths, 0, 500)) return { ok: false, error: '阵亡数无效' }
  if (!isValidInt(candidate.rank, 1, 8)) return { ok: false, error: '本局名次无效' }
  if (
    typeof candidate.scoreTime !== 'number' ||
    !Number.isFinite(candidate.scoreTime) ||
    candidate.scoreTime < 0 ||
    candidate.scoreTime > MATCH_TIME
  ) {
    return { ok: false, error: '对局时间无效' }
  }
  return {
    ok: true,
    value: {
      name: nameResult.value,
      role: candidate.role,
      xp: candidate.xp,
      level: candidate.level,
      kills: candidate.kills,
      deaths: candidate.deaths,
      rank: candidate.rank,
      scoreTime: roundScoreTime(candidate.scoreTime),
    },
  }
}

function isValidEntry(raw: unknown): raw is LeaderboardEntry {
  if (!raw || typeof raw !== 'object') return false
  const item = raw as Record<string, unknown>
  if (typeof item.id !== 'string' || !item.id.trim()) return false
  if (typeof item.name !== 'string') return false
  if (!validateNickname(item.name).ok) return false
  if (item.role !== 'archer' && item.role !== 'assassin') return false
  if (!isValidInt(item.xp, 0, 9999)) return false
  if (!isValidInt(item.level, 1, LEVELS.length) || item.level !== expectedLevel(item.xp)) return false
  if (!isValidInt(item.kills, 0, 500)) return false
  if (!isValidInt(item.deaths, 0, 500)) return false
  if (!isValidInt(item.rank, 1, 8)) return false
  if (
    typeof item.scoreTime !== 'number' ||
    !Number.isFinite(item.scoreTime) ||
    item.scoreTime < 0 ||
    item.scoreTime > MATCH_TIME
  ) {
    return false
  }
  if (typeof item.createdAt !== 'string' || !item.createdAt) return false
  return true
}

function normalizeEntries(raw: unknown[]): LeaderboardEntry[] {
  return raw
    .filter(isValidEntry)
    .map((entry) => ({
      ...entry,
      name: normalizeNickname(entry.name),
      scoreTime: roundScoreTime(entry.scoreTime),
    }))
    .sort(compareLeaderboardEntry)
    .slice(0, LEADERBOARD_LIMIT)
}

function compareScoreTuple(
  a: Pick<LeaderboardEntry, 'xp' | 'kills' | 'deaths' | 'scoreTime'>,
  b: Pick<LeaderboardEntry, 'xp' | 'kills' | 'deaths' | 'scoreTime'>,
): number {
  return b.xp - a.xp || b.kills - a.kills || a.deaths - b.deaths || a.scoreTime - b.scoreTime
}

export function compareLeaderboardEntry(a: LeaderboardEntry, b: LeaderboardEntry): number {
  const scoreDiff = compareScoreTuple(a, b)
  if (scoreDiff !== 0) return scoreDiff
  if (a.createdAt < b.createdAt) return -1
  if (a.createdAt > b.createdAt) return 1
  return 0
}

export function qualifiesForLeaderboard(
  entries: readonly LeaderboardEntry[],
  candidate: Pick<LeaderboardEntry, 'xp' | 'kills' | 'deaths' | 'scoreTime'>,
): boolean {
  const sorted = [...entries].sort(compareLeaderboardEntry).slice(0, LEADERBOARD_LIMIT)
  if (sorted.length < LEADERBOARD_LIMIT) return true
  return compareScoreTuple(candidate, sorted[LEADERBOARD_LIMIT - 1]) < 0
}

export function expectedPlacement(
  entries: readonly LeaderboardEntry[],
  candidate: Pick<LeaderboardEntry, 'xp' | 'kills' | 'deaths' | 'scoreTime'>,
): number | null {
  const sorted = [...entries].sort(compareLeaderboardEntry).slice(0, LEADERBOARD_LIMIT)
  if (sorted.length >= LEADERBOARD_LIMIT && compareScoreTuple(candidate, sorted[LEADERBOARD_LIMIT - 1]) >= 0) {
    return null
  }
  let index = 0
  while (index < sorted.length && compareScoreTuple(candidate, sorted[index]) >= 0) {
    index++
  }
  return index < LEADERBOARD_LIMIT ? index + 1 : null
}

export function xpNeededForTop10(entries: readonly LeaderboardEntry[], xp: number): number {
  const sorted = [...entries].sort(compareLeaderboardEntry).slice(0, LEADERBOARD_LIMIT)
  if (sorted.length < LEADERBOARD_LIMIT) return 0
  const tenthXp = sorted[LEADERBOARD_LIMIT - 1].xp
  if (xp > tenthXp) return 0
  return tenthXp - xp + 1
}

function makeEntryId(): string {
  const randomUUID = globalThis.crypto?.randomUUID
  if (typeof randomUUID === 'function') return randomUUID.call(globalThis.crypto)
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0')
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${hex()}-${hex()}${hex()}${hex()}`
}

export function insertLeaderboardEntry(
  entries: readonly LeaderboardEntry[],
  candidate: LeaderboardCandidate,
  now: Date = new Date(),
  id?: string,
): { accepted: boolean; placement: number | null; entryId: string | null; entries: LeaderboardEntry[] } {
  const sorted = [...entries].sort(compareLeaderboardEntry).slice(0, LEADERBOARD_LIMIT)
  const validated = validateCandidate(candidate)
  if (!validated.ok) {
    return { accepted: false, placement: null, entryId: null, entries: sorted }
  }
  if (!qualifiesForLeaderboard(sorted, validated.value)) {
    return { accepted: false, placement: null, entryId: null, entries: sorted }
  }
  const entry: LeaderboardEntry = {
    id: id ?? makeEntryId(),
    ...validated.value,
    createdAt: now.toISOString(),
  }
  const next = [...sorted, entry].sort(compareLeaderboardEntry).slice(0, LEADERBOARD_LIMIT)
  const index = next.findIndex((item) => item.id === entry.id)
  if (index === -1) {
    return { accepted: false, placement: null, entryId: null, entries: sorted }
  }
  return { accepted: true, placement: index + 1, entryId: entry.id, entries: next }
}

function getStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function loadSavedNickname(): string {
  const storage = getStorage()
  if (!storage) return ''
  try {
    const raw = storage.getItem(NICKNAME_KEY) ?? ''
    const check = validateNickname(raw)
    return check.ok ? check.value : ''
  } catch {
    return ''
  }
}

export function saveNickname(raw: string): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const check = validateNickname(raw)
    if (check.ok) storage.setItem(NICKNAME_KEY, check.value)
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function readLocalLeaderboard(): LeaderboardEntry[] {
  const storage = getStorage()
  if (!storage) return []
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return normalizeEntries(parsed)
  } catch {
    return []
  }
}

export function writeLocalLeaderboard(entries: readonly LeaderboardEntry[]): void {
  const storage = getStorage()
  if (!storage) return
  try {
    const sorted = [...entries].sort(compareLeaderboardEntry).slice(0, LEADERBOARD_LIMIT)
    storage.setItem(STORAGE_KEY, JSON.stringify(sorted))
  } catch {
    // Ignore storage quota/privacy errors
  }
}

function isFileProtocol(): boolean {
  try {
    return typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'file:'
  } catch {
    return false
  }
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await fetcher(input, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchLeaderboard(
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<LeaderboardResult> {
  if (isFileProtocol() || typeof fetcher !== 'function') {
    return { entries: readLocalLeaderboard(), source: 'local' }
  }
  try {
    const response = await fetchWithTimeout(fetcher, API_ENDPOINT, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
    if (!response.ok) {
      return { entries: readLocalLeaderboard(), source: 'local' }
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !contentType.toLowerCase().includes('application/json')) {
      return { entries: readLocalLeaderboard(), source: 'local' }
    }
    const data: unknown = await response.json()
    if (!data || typeof data !== 'object' || !Array.isArray((data as { entries?: unknown }).entries)) {
      return { entries: readLocalLeaderboard(), source: 'local' }
    }
    return {
      entries: normalizeEntries((data as { entries: unknown[] }).entries),
      source: 'online',
    }
  } catch {
    return { entries: readLocalLeaderboard(), source: 'local' }
  }
}

function submitToLocal(candidate: LeaderboardCandidate): SubmitResult {
  const current = readLocalLeaderboard()
  const result = insertLeaderboardEntry(current, candidate)
  if (result.accepted) writeLocalLeaderboard(result.entries)
  return {
    ok: true,
    accepted: result.accepted,
    placement: result.placement,
    entryId: result.entryId,
    entries: result.entries,
    source: 'local',
  }
}

export async function submitLeaderboardScore(
  candidate: LeaderboardCandidate,
  preferredSource?: LeaderboardSource,
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<SubmitResult> {
  const validated = validateCandidate(candidate)
  if (!validated.ok) {
    return {
      ok: false,
      accepted: false,
      placement: null,
      entryId: null,
      entries: readLocalLeaderboard(),
      source: preferredSource ?? (isFileProtocol() ? 'local' : 'online'),
      error: validated.error,
    }
  }
  if (preferredSource === 'local' || isFileProtocol() || typeof fetcher !== 'function') {
    return submitToLocal(validated.value)
  }
  try {
    const response = await fetchWithTimeout(fetcher, API_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      cache: 'no-store',
      body: JSON.stringify(validated.value),
    })
    if (response.status === 400 || response.status === 429) {
      let message = response.status === 429 ? '提交过于频繁，请稍后再试' : '提交数据未通过校验'
      try {
        const errData = (await response.json()) as { error?: unknown }
        if (typeof errData?.error === 'string' && errData.error.trim()) {
          message = errData.error.trim()
        }
      } catch {
        // Keep default message when JSON body is absent
      }
      return {
        ok: false,
        accepted: false,
        placement: null,
        entryId: null,
        entries: [],
        source: 'online',
        error: message,
      }
    }
    if (response.status === 404 || response.status === 405 || response.status >= 500 || !response.ok) {
      return submitToLocal(validated.value)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !contentType.toLowerCase().includes('application/json')) {
      return submitToLocal(validated.value)
    }
    const data: unknown = await response.json()
    if (!data || typeof data !== 'object') {
      return submitToLocal(validated.value)
    }
    const payload = data as {
      accepted?: unknown
      placement?: unknown
      entryId?: unknown
      entries?: unknown
    }
    if (typeof payload.accepted !== 'boolean' || !Array.isArray(payload.entries)) {
      return submitToLocal(validated.value)
    }
    return {
      ok: true,
      accepted: payload.accepted,
      placement: typeof payload.placement === 'number' ? payload.placement : null,
      entryId: typeof payload.entryId === 'string' ? payload.entryId : null,
      entries: normalizeEntries(payload.entries),
      source: 'online',
    }
  } catch {
    return submitToLocal(validated.value)
  }
}
