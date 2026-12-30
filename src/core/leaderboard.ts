import { LEVELS, MATCH_TIME } from '../config/balance'
import { REPLAY_VERSION, ReplayRecorder } from './soloReplay'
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
  terminal?: boolean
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

async function fetchJson(
  fetcher: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
  timeout = REQUEST_TIMEOUT_MS,
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const response = await fetcher(input, { ...init, signal: controller.signal })
    const type = response.headers.get('content-type')
    const raw: unknown = !type || type.toLowerCase().includes('application/json')
      ? await response.json().catch(() => null)
      : null
    const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined
    return { ok: response.ok, status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

export interface RankedMatch {
  matchId: string
  token: string
  seed: number
  recording: ReplayRecorder
}

async function requestMatch(
  path: 'prepare' | 'start',
  fields: { role?: Role; draftId?: string },
  fetcher = globalThis.fetch,
) {
  if (isFileProtocol() || typeof fetcher !== 'function') return
  try {
    const { ok, data } = await fetchJson(fetcher, API_ENDPOINT + '/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: REPLAY_VERSION, ...fields }),
      cache: 'no-store',
      redirect: 'error',
    }, 2500)
    if (ok && data?.version === REPLAY_VERSION && isValidInt(data.seed, 0, 0xffffffff)) {
      return { seed: data.seed, role: data.role, draftId: data.draftId, matchId: data.matchId, token: data.token }
    }
  } catch {
    // Static sites, offline builds and mismatched releases stay local.
  }
}

export async function prepareMap(fetcher = globalThis.fetch): Promise<{ draftId: string; seed: number } | undefined> {
  const draft = await requestMatch('prepare', {}, fetcher)
  if (typeof draft?.draftId === 'string' && /^[a-f0-9]{32}$/.test(draft.draftId)) {
    return { draftId: draft.draftId, seed: draft.seed }
  }
}

export async function startRankedMatch(
  role: Role,
  draftId?: string,
  fetcher = globalThis.fetch,
): Promise<RankedMatch | undefined> {
  const ticket = await requestMatch('start', { role, draftId }, fetcher)
  if (ticket?.role !== role || typeof ticket.matchId !== 'string' || !/^[a-f0-9]{32}$/.test(ticket.matchId) ||
      typeof ticket.token !== 'string' || !/^[a-f0-9]{64}$/.test(ticket.token)) return
  return { matchId: ticket.matchId, token: ticket.token, seed: ticket.seed, recording: new ReplayRecorder() }
}

export async function fetchLeaderboard(
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<LeaderboardResult> {
  if (!isFileProtocol() && typeof fetcher === 'function') {
    try {
      const { ok, data } = await fetchJson(fetcher, API_ENDPOINT, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (ok && Array.isArray(data?.entries)) return { entries: normalizeEntries(data.entries), source: 'online' }
    } catch {
      // The local board works independently of the API.
    }
  }
  return { entries: readLocalLeaderboard(), source: 'local' }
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
  ranked?: RankedMatch,
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<SubmitResult> {
  const online = !!ranked && !isFileProtocol() && typeof fetcher === 'function'
  const failure = (error: string, terminal = false): SubmitResult => ({
    ...(terminal ? { terminal } : {}),
    ok: false, accepted: false, placement: null, entryId: null, entries: [],
    source: online ? 'online' : 'local', error,
  })
  const validated = validateCandidate(candidate)
  if (!validated.ok) return failure(validated.error)
  if (!online || !ranked) return submitToLocal(validated.value)

  let replay: string
  try {
    replay = ranked.recording.encode()
  } catch {
    return failure('操作记录不完整，本局无法验证', true)
  }
  try {
    const { ok, status, data } = await fetchJson(fetcher, API_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      body: JSON.stringify({
        name: validated.value.name, matchId: ranked.matchId, token: ranked.token,
        version: REPLAY_VERSION, replay,
      }),
    }, 15000)
    if (status >= 400 && status < 500 && status !== 404) {
      const error = typeof data?.error === 'string' ? data.error : '提交未通过验证'
      return failure(error, [409, 413, 422].includes(status))
    }
    if (!ok) return submitToLocal(validated.value)
    if (typeof data?.accepted !== 'boolean' || !Array.isArray(data.entries)) {
      return failure('未收到验证结果，请查看全服榜', true)
    }
    const entries = normalizeEntries(data.entries)
    if (!data.accepted) {
      return { ok: true, accepted: false, placement: null, entryId: null, entries, source: 'online' }
    }
    if (!isValidInt(data.placement, 1, LEADERBOARD_LIMIT) || typeof data.entryId !== 'string' ||
        entries[data.placement - 1]?.id !== data.entryId) {
      return failure('未收到有效排名，请查看全服榜', true)
    }
    return { ok: true, accepted: true, placement: data.placement, entryId: data.entryId, entries, source: 'online' }
  } catch {
    return submitToLocal(validated.value)
  }
}
