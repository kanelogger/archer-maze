import { MATCH_TICKS, REPLAY_VERSION, ReplayRecorder } from '../core/soloReplay'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  compareLeaderboardEntry,
  expectedLevel,
  expectedPlacement,
  fetchLeaderboard,
  insertLeaderboardEntry,
  LEADERBOARD_LIMIT,
  loadSavedNickname,
  NICKNAME_KEY,
  normalizeNickname,
  prepareMap,
  startRankedMatch,
  qualifiesForLeaderboard,
  readLocalLeaderboard,
  saveNickname,
  STORAGE_KEY,
  submitLeaderboardScore,
  validateCandidate,
  validateNickname,
  writeLocalLeaderboard,
  xpNeededForTop10,
  type LeaderboardCandidate,
  type LeaderboardEntry,
} from '../core/leaderboard'
import {
  escapeHtml,
  leaderboardDialogMarkup,
  leaderboardTableMarkup,
  resultsLeaderboardSection,
} from '../ui/Leaderboard'

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null
    },
    removeItem(key: string) {
      data.delete(key)
    },
    setItem(key: string, value: string) {
      data.set(key, String(value))
    },
  }
}

function makeEntry(overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  const xp = overrides.xp ?? 100
  return {
    id: overrides.id ?? 'entry-1',
    name: overrides.name ?? '弓手',
    role: overrides.role ?? 'archer',
    xp,
    level: overrides.level ?? expectedLevel(xp),
    kills: overrides.kills ?? 3,
    deaths: overrides.deaths ?? 1,
    rank: overrides.rank ?? 1,
    scoreTime: overrides.scoreTime ?? 200,
    createdAt: overrides.createdAt ?? '2026-12-28T08:00:00.000Z',
  }
}

function makeCandidate(overrides: Partial<LeaderboardCandidate> = {}): LeaderboardCandidate {
  const xp = overrides.xp ?? 120
  return {
    name: overrides.name ?? '新纪录',
    role: overrides.role ?? 'archer',
    xp,
    level: overrides.level ?? expectedLevel(xp),
    kills: overrides.kills ?? 5,
    deaths: overrides.deaths ?? 1,
    rank: overrides.rank ?? 1,
    scoreTime: overrides.scoreTime ?? 240.556,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

const ticket = { version: REPLAY_VERSION, role: 'archer', seed: 0, matchId: '1'.repeat(32), token: 'a'.repeat(64) }

function completeMatch() {
  const recording = new ReplayRecorder()
  for (let i = 0; i < MATCH_TICKS; i++) recording.record()
  return { ...ticket, recording }
}

let storage: Storage

beforeEach(() => {
  storage = createMemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('location', { protocol: 'https:' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('nickname normalization & validation', () => {
  it('trims and collapses whitespace runs', () => {
    expect(normalizeNickname('  影   羽  ')).toBe('影 羽')
    expect(validateNickname('  影   羽  ')).toEqual({ ok: true, value: '影 羽' })
  })

  it('rejects empty, overly long, and control-character nicknames', () => {
    expect(validateNickname('   ').ok).toBe(false)
    expect(validateNickname('123456789012').ok).toBe(true)
    expect(validateNickname('1234567890123').ok).toBe(false)
    expect(validateNickname('一二三四五六七八九十甲乙').ok).toBe(true)
    expect(validateNickname('一二三四五六七八九十甲乙丙').ok).toBe(false)
    expect(validateNickname('bad\nname').ok).toBe(false)
    expect(validateNickname('bad\tname').ok).toBe(false)
    expect(validateNickname('bad\x00name').ok).toBe(false)
    expect(validateNickname('bad\x7fname').ok).toBe(false)
  })

  it('saves and loads validated nicknames from localStorage', () => {
    saveNickname('  夜   刃  ')
    expect(storage.getItem(NICKNAME_KEY)).toBe('夜 刃')
    expect(loadSavedNickname()).toBe('夜 刃')
    saveNickname('invalid\nname')
    expect(loadSavedNickname()).toBe('夜 刃')
  })
})

describe('candidate validation', () => {
  it('rounds scoreTime to 2 decimals and checks level matches LEVELS', () => {
    const valid = validateCandidate(makeCandidate({ xp: 110, level: 6, scoreTime: 123.456 }))
    expect(valid).toEqual({
      ok: true,
      value: expect.objectContaining({ xp: 110, level: 6, scoreTime: 123.46 }),
    })
    expect(validateCandidate(makeCandidate({ xp: 110, level: 5 })).ok).toBe(false)
    expect(validateCandidate(makeCandidate({ role: 'mage' as 'archer' })).ok).toBe(false)
    expect(validateCandidate(makeCandidate({ xp: -1, level: 1 })).ok).toBe(false)
    expect(validateCandidate(makeCandidate({ xp: 10000, level: 6 })).ok).toBe(false)
    expect(validateCandidate(makeCandidate({ scoreTime: 300.01 })).ok).toBe(false)
    expect(validateCandidate(makeCandidate({ scoreTime: Number.NaN })).ok).toBe(false)
  })
})

describe('sorting, tie-breakers, qualification, and Top 10 cap', () => {
  it('sorts by xp desc, kills desc, deaths asc, scoreTime asc, createdAt asc', () => {
    const list: LeaderboardEntry[] = [
      makeEntry({ id: 't-late', xp: 100, kills: 5, deaths: 1, scoreTime: 200, createdAt: '2026-12-28T09:00:00.000Z' }),
      makeEntry({ id: 't-early', xp: 100, kills: 5, deaths: 1, scoreTime: 200, createdAt: '2026-12-28T08:00:00.000Z' }),
      makeEntry({ id: 'faster', xp: 100, kills: 5, deaths: 1, scoreTime: 150 }),
      makeEntry({ id: 'fewer-deaths', xp: 100, kills: 5, deaths: 0, scoreTime: 299 }),
      makeEntry({ id: 'more-kills', xp: 100, kills: 6, deaths: 9, scoreTime: 299 }),
      makeEntry({ id: 'more-xp', xp: 101, kills: 0, deaths: 9, scoreTime: 299 }),
    ]
    const ids = [...list].sort(compareLeaderboardEntry).map((e) => e.id)
    expect(ids).toEqual(['more-xp', 'more-kills', 'fewer-deaths', 'faster', 't-early', 't-late'])
  })

  it('truncates to Top 10 and allows duplicate nicknames', () => {
    let entries: LeaderboardEntry[] = []
    for (let i = 0; i < 12; i++) {
      const res = insertLeaderboardEntry(
        entries,
        makeCandidate({ name: '同名射手', xp: 50 + i * 10, kills: i }),
        new Date(`2026-12-28T08:0${Math.min(i, 9)}:00.000Z`),
        `id-${i}`,
      )
      expect(res.accepted).toBe(true)
      entries = res.entries
    }
    expect(entries).toHaveLength(LEADERBOARD_LIMIT)
    expect(entries.every((e) => e.name === '同名射手')).toBe(true)
    expect(entries[0].xp).toBe(160)
    expect(entries[9].xp).toBe(70)
  })

  it('computes qualifiesForLeaderboard, expectedPlacement, and xpNeededForTop10 accurately', () => {
    const full = Array.from({ length: 10 }, (_, i) =>
      makeEntry({
        id: `e-${i}`,
        xp: 200 - i * 10,
        kills: 5,
        deaths: 1,
        scoreTime: 200,
      }),
    )
    // 10th place is xp=110, kills=5, deaths=1, scoreTime=200
    expect(qualifiesForLeaderboard(full, { xp: 110, kills: 5, deaths: 1, scoreTime: 200 })).toBe(false)
    expect(expectedPlacement(full, { xp: 110, kills: 5, deaths: 1, scoreTime: 200 })).toBeNull()
    expect(xpNeededForTop10(full, 110)).toBe(1)
    expect(xpNeededForTop10(full, 95)).toBe(16)

    // Strictly beats 10th on tie-breaker (fewer deaths)
    expect(qualifiesForLeaderboard(full, { xp: 110, kills: 5, deaths: 0, scoreTime: 250 })).toBe(true)
    expect(expectedPlacement(full, { xp: 110, kills: 5, deaths: 0, scoreTime: 250 })).toBe(10)

    // Ties #1 on score tuple -> lands at #2 due to newer createdAt
    expect(expectedPlacement(full, { xp: 200, kills: 5, deaths: 1, scoreTime: 200 })).toBe(2)

    // Strictly beats #1 -> lands at #1
    expect(expectedPlacement(full, { xp: 201, kills: 0, deaths: 5, scoreTime: 299 })).toBe(1)

    // Less than 10 entries -> always qualifies and needs 0 XP
    expect(qualifiesForLeaderboard(full.slice(0, 5), { xp: 0, kills: 0, deaths: 5, scoreTime: 300 })).toBe(true)
    expect(xpNeededForTop10(full.slice(0, 5), 0)).toBe(0)
  })
})

describe('fetchLeaderboard & submitLeaderboardScore with fallback', () => {
  it('returns online entries when API succeeds', async () => {
    const serverEntries = [makeEntry({ id: 'srv-1', name: '云端箭神', xp: 180 })]
    const fetcher = vi.fn(async () => jsonResponse({ entries: serverEntries }))
    const res = await fetchLeaderboard(fetcher)
    expect(res.source).toBe('online')
    expect(res.entries).toEqual(serverEntries)
  })

  it('falls back to localStorage on 404, network error, non-JSON, or file: protocol', async () => {
    const localEntries = [makeEntry({ id: 'loc-1', name: '本地射手', xp: 90 })]
    writeLocalLeaderboard(localEntries)

    const notFound = await fetchLeaderboard(vi.fn(async () => new Response('Not Found', { status: 404 })))
    expect(notFound).toEqual({ entries: localEntries, source: 'local' })

    const networkErr = await fetchLeaderboard(vi.fn(async () => { throw new Error('offline') }))
    expect(networkErr).toEqual({ entries: localEntries, source: 'local' })

    const htmlResp = await fetchLeaderboard(
      vi.fn(async () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })),
    )
    expect(htmlResp).toEqual({ entries: localEntries, source: 'local' })

    vi.stubGlobal('location', { protocol: 'file:' })
    const fileFetcher = vi.fn()
    const fileRes = await fetchLeaderboard(fileFetcher)
    expect(fileRes).toEqual({ entries: localEntries, source: 'local' })
    expect(fileFetcher).not.toHaveBeenCalled()
  })

  it('preloads a server map and exchanges the draft for a role-specific ticket', async () => {
    const draft = { draftId: 'f'.repeat(32), seed: 0, version: REPLAY_VERSION }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse(draft)).mockResolvedValueOnce(jsonResponse(ticket))
    const map = await prepareMap(fetcher)
    expect(map?.seed).toBe(0)
    const match = await startRankedMatch('archer', map?.draftId, fetcher)
    expect(match).toMatchObject({ matchId: ticket.matchId, token: ticket.token, seed: draft.seed })
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/leaderboard/prepare', '/api/leaderboard/start'])
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({
      role: 'archer', draftId: draft.draftId, version: REPLAY_VERSION,
    })
  })

  it('keeps offline, missing, invalid and mismatched tickets off the public board', async () => {
    for (const response of [{ ...ticket, version: 'old' }, { ...ticket, seed: -1 },
      { ...ticket, role: 'assassin' }, { ...ticket, token: 'x' }, {}]) {
      expect(await startRankedMatch('archer', undefined, async () => jsonResponse(response))).toBeUndefined()
    }
    const fetcher = vi.fn()
    expect((await submitLeaderboardScore(makeCandidate(), undefined, fetcher)).source).toBe('local')
    vi.stubGlobal('location', { protocol: 'file:' })
    expect(await prepareMap(fetcher)).toBeUndefined()
    expect(await startRankedMatch('archer', undefined, fetcher)).toBeUndefined()
    expect((await submitLeaderboardScore(makeCandidate(), completeMatch(), fetcher)).source).toBe('local')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('sends no score fields or seed and accepts only server entries', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({
      accepted: true, placement: 1, entryId: 'server', entries: [makeEntry({ id: 'server', xp: 51 })],
    }))
    const proof = completeMatch()
    const result = await submitLeaderboardScore(makeCandidate({ xp: 9000 }), proof, fetcher)
    expect(result.entries[0].xp).toBe(51)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('/api/leaderboard')
    expect(JSON.parse(String(init?.body))).toEqual({
      name: '新纪录', matchId: ticket.matchId, token: ticket.token,
      version: ticket.version, replay: proof.recording.encode(),
    })
    expect(readLocalLeaderboard()).toEqual([])
  })

  it('rejects incomplete recordings and server refusals without a local success message', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const partial = { ...ticket, recording: new ReplayRecorder() }
    expect((await submitLeaderboardScore(makeCandidate(), partial, fetcher)).ok).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    for (const status of [409, 413, 422, 425]) {
      fetcher.mockResolvedValueOnce(jsonResponse({ error: '对局拒绝' }, status))
      const result = await submitLeaderboardScore(makeCandidate(), completeMatch(), fetcher)
      expect(result.ok).toBe(false)
      expect(Boolean(result.terminal)).toBe(status !== 425)
    }
    expect(readLocalLeaderboard()).toEqual([])
  })

  it('submits online when healthy and falls back to localStorage on 404/network failure', async () => {
    const candidate = makeCandidate({ name: '疾风', xp: 150, level: 6 })
    const onlineEntry = makeEntry({ id: 'on-1', name: '疾风', xp: 150, level: 6 })
    const onlineRes = await submitLeaderboardScore(
      candidate,
      completeMatch(),
      vi.fn(async () => jsonResponse({ accepted: true, placement: 1, entryId: 'on-1', entries: [onlineEntry] })),
    )
    expect(onlineRes).toMatchObject({ ok: true, accepted: true, placement: 1, entryId: 'on-1', source: 'online' })
    expect(storage.getItem(STORAGE_KEY)).toBeNull()

    const fallbackRes = await submitLeaderboardScore(
      candidate,
      completeMatch(),
      vi.fn(async () => new Response('Missing', { status: 404 })),
    )
    expect(fallbackRes).toMatchObject({ ok: true, accepted: true, placement: 1, source: 'local' })
    expect(readLocalLeaderboard()).toHaveLength(1)
    expect(readLocalLeaderboard()[0].name).toBe('疾风')
  })

  it('does not confirm an inconsistent online placement or an invalid response', async () => {
    const proof = completeMatch()
    for (const body of [{}, { accepted: true, placement: 1, entryId: 'unknown', entries: [makeEntry()] }]) {
      const result = await submitLeaderboardScore(makeCandidate(), proof, async () => jsonResponse(body))
      expect(result).toMatchObject({ ok: false, terminal: true, accepted: false })
    }
    expect(readLocalLeaderboard()).toEqual([])
  })

  it('keeps a failed network submission local and never retries it', async () => {
    const fetcher = vi.fn(async () => { throw Error('offline') })
    const result = await submitLeaderboardScore(makeCandidate(), completeMatch(), fetcher)
    expect(result).toMatchObject({ source: 'local', accepted: true })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(readLocalLeaderboard()).toHaveLength(1)
  })

  it('propagates 400 and 429 errors without falling back to localStorage', async () => {
    const candidate = makeCandidate({ name: '射手', xp: 120, level: 6 })

    const badReq = await submitLeaderboardScore(
      candidate,
      completeMatch(),
      vi.fn(async () => jsonResponse({ error: 'level mismatch' }, 400)),
    )
    expect(badReq).toEqual({
      ok: false,
      accepted: false,
      placement: null,
      entryId: null,
      entries: [],
      source: 'online',
      error: 'level mismatch',
    })
    expect(readLocalLeaderboard()).toHaveLength(0)

    const rateLimited = await submitLeaderboardScore(
      candidate,
      completeMatch(),
      vi.fn(async () => jsonResponse({ error: 'too many requests' }, 429)),
    )
    expect(rateLimited.ok).toBe(false)
    expect(rateLimited.source).toBe('online')
    expect(rateLimited.error).toBe('too many requests')
    expect(readLocalLeaderboard()).toHaveLength(0)
  })
})

describe('rendering & XSS escaping', () => {
  it('escapes HTML special characters in nicknames and error messages', () => {
    expect(escapeHtml(`<img src=x onerror="alert('1')">`)).toBe(
      '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;',
    )
    const xssEntry = makeEntry({ id: 'x1" onclick="bad()', name: '<script>alert(1)</script>', role: 'assassin' })
    const table = leaderboardTableMarkup([xssEntry], xssEntry.id)
    expect(table).not.toContain('<script>')
    expect(table).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(table).not.toContain('onclick="bad()"')
    expect(table).toContain('lb-highlight')
    expect(table).toContain('刺客')

    const dialog = leaderboardDialogMarkup([], 'local', false, '<b>boom</b>')
    expect(dialog).toContain('本地前十 · 离线模式')
    expect(dialog).toContain('暂无上榜记录，完成一局 5 分钟对局即可冲击前十')
    expect(dialog).not.toContain('<b>boom</b>')
    expect(dialog).toContain('&lt;b&gt;boom&lt;/b&gt;')

    const onlineDialog = leaderboardDialogMarkup([xssEntry], 'online', false)
    expect(onlineDialog).toContain('全服前十')

    const section = resultsLeaderboardSection(
      Array.from({ length: 10 }, (_, i) => makeEntry({ id: `e${i}`, xp: 100 - i * 5 })),
      'online',
      { role: 'archer', xp: 40, level: 3, kills: 1, deaths: 1, rank: 8, scoreTime: 250 },
    )
    expect(section.qualifies).toBe(false)
    expect(section.hint).toBe('距第 10 名还差 16 XP')
  })
})
