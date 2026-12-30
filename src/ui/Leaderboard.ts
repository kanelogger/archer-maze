import { MATCH_TIME } from '../config/balance'
import {
  expectedPlacement,
  fetchLeaderboard,
  loadSavedNickname,
  NICKNAME_MAX,
  qualifiesForLeaderboard,
  readLocalLeaderboard,
  type RankedMatch,
  saveNickname,
  submitLeaderboardScore,
  validateNickname,
  xpNeededForTop10,
  type LeaderboardCandidate,
  type LeaderboardEntry,
  type LeaderboardSource,
} from '../core/leaderboard'
import type { MatchHistory } from '../core/MatchHistory'
import type { Actor, Role } from '../core/types'
import { icon } from './icons'
import './leaderboard.css'

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function roleLabel(role: Role): string {
  return role === 'assassin' ? '刺客' : '弓箭手'
}

export function sourceBadgeMarkup(source: LeaderboardSource): string {
  return source === 'online'
    ? '<span class="lb-source lb-online">全服前十</span>'
    : '<span class="lb-source lb-local">本地前十 · 离线模式</span>'
}

export function leaderboardTableMarkup(
  entries: readonly LeaderboardEntry[],
  highlightId?: string | null,
): string {
  if (!entries.length) {
    return '<p class="lb-empty">暂无上榜记录，完成一局 5 分钟对局即可冲击前十</p>'
  }
  const rows = entries
    .map((entry, index) => {
      const highlighted = Boolean(highlightId && entry.id === highlightId)
      const rankCell = index === 0 ? icon('crown') : String(index + 1)
      const safeName = escapeHtml(entry.name)
      const roleClass = entry.role === 'assassin' ? 'lb-role lb-role-assassin' : 'lb-role'
      return `<tr class="${highlighted ? 'lb-highlight me' : ''}" data-entry-id="${escapeHtml(entry.id)}">
        <td>${rankCell}</td>
        <td class="lb-name-cell" title="${safeName}">${safeName}</td>
        <td><span class="${roleClass}">${roleLabel(entry.role)}</span></td>
        <td>Lv.${entry.level}</td>
        <td>${entry.kills}</td>
        <td>${entry.deaths}</td>
        <td>${entry.xp} XP</td>
      </tr>`
    })
    .join('')
  return `<div class="lb-table-wrap">
    <table class="lb-table">
      <thead><tr><th>排名</th><th>昵称</th><th>职业</th><th>等级</th><th>击杀</th><th>阵亡</th><th>经验</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`
}

export function leaderboardDialogMarkup(
  entries: readonly LeaderboardEntry[],
  source: LeaderboardSource,
  loading = false,
  error?: string,
  highlightId?: string | null,
): string {
  const meta = loading ? '' : `<div class="lb-meta">${sourceBadgeMarkup(source)}</div>`
  const errHtml = error ? `<p class="lb-error" role="alert">${escapeHtml(error)}</p>` : ''
  const body = loading
    ? '<p class="lb-loading" role="status">正在加载排行榜…</p>'
    : leaderboardTableMarkup(entries, highlightId)
  return `
    <h2 id="leaderboard-title">排行榜</h2>
    <button class="close" data-action="close" aria-label="关闭">${icon('close')}</button>
    ${meta}
    ${errHtml}
    ${body}
    <div class="lb-footer"><button class="link" data-action="close">关闭</button></div>`
}

export function resultsLeaderboardSection(
  entries: readonly LeaderboardEntry[],
  source: LeaderboardSource,
  candidate: Omit<LeaderboardCandidate, 'name'>,
  highlightId?: string | null,
): { boardHtml: string; qualifies: boolean; placement: number | null; hint: string | null } {
  const boardHtml = `<div class="lb-board-head">${sourceBadgeMarkup(source)}</div>${leaderboardTableMarkup(entries, highlightId)}`
  const qualifies = qualifiesForLeaderboard(entries, candidate)
  if (!qualifies) {
    const need = xpNeededForTop10(entries, candidate.xp)
    return {
      boardHtml,
      qualifies: false,
      placement: null,
      hint: need > 0 ? `距第 10 名还差 ${need} XP` : '本局未进入前十',
    }
  }
  return {
    boardHtml,
    qualifies: true,
    placement: expectedPlacement(entries, candidate) ?? entries.length + 1,
    hint: null,
  }
}

type ResultTab = 'standings' | 'recap' | 'leaderboard'

function setErrorLink(input: HTMLInputElement, errorId: string, shown: boolean) {
  const ids = (input.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId)
  if (shown) ids.push(errorId)
  if (ids.length) input.setAttribute('aria-describedby', ids.join(' '))
  else input.removeAttribute('aria-describedby')
}

export function bindResultsLeaderboard(
  panel: HTMLDialogElement,
  history: MatchHistory,
  ranks: Actor[],
  candidate: Omit<LeaderboardCandidate, 'name'>,
  isActive: () => boolean,
  ranked?: RankedMatch,
): void {
  const tabButtons = Array.from(panel.querySelectorAll<HTMLButtonElement>('.result-tabs [role="tab"]'))
  const standingsView = panel.querySelector<HTMLElement>('#result-standings')
  const recapView = panel.querySelector<HTMLElement>('.recap')
  const boardView = panel.querySelector<HTMLElement>('#result-leaderboard')
  const slot = panel.querySelector<HTMLElement>('.lb-result-slot')
  if (!standingsView || !recapView || !boardView || !slot) return

  // Wire recap slider locally so Recap.ts stays unmodified and mutually exclusive with tabs.
  const slider = recapView.querySelector<HTMLInputElement>('input')
  const rival = ranks.find((a) => a.id)
  const updateRecap = () => {
    if (!slider || !rival) return
    const n = slider.valueAsNumber
    const clock = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
    recapView.style.setProperty('--cursor', (n / MATCH_TIME) * 100 + '%')
    const output = recapView.querySelector('output')
    if (output) {
      output.textContent = `${clock}　你 ${history.series[0][n]} XP　·　${rival.name} ${history.series[rival.id][n]} XP`
    }
  }
  if (slider) {
    slider.oninput = updateRecap
    updateRecap()
  }

  const switchTab = (target: ResultTab) => {
    standingsView.hidden = target !== 'standings'
    recapView.hidden = target !== 'recap'
    boardView.hidden = target !== 'leaderboard'
    for (const btn of tabButtons) {
      const selected = btn.dataset.tab === target
      btn.setAttribute('aria-selected', String(selected))
      btn.tabIndex = selected ? 0 : -1
    }
    if (target === 'recap') updateRecap()
  }

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as ResultTab | undefined
      if (tab === 'standings' || tab === 'recap' || tab === 'leaderboard') switchTab(tab)
    })
    btn.addEventListener('keydown', (e) => {
      const idx = tabButtons.indexOf(btn)
      if (idx === -1) return
      let nextIdx = -1
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabButtons.length
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length
      else if (e.key === 'Home') nextIdx = 0
      else if (e.key === 'End') nextIdx = tabButtons.length - 1
      if (nextIdx >= 0) {
        e.preventDefault()
        const nextBtn = tabButtons[nextIdx]
        nextBtn.focus()
        nextBtn.click()
      }
    })
  }
  switchTab('standings')

  const renderBoard = (
    entries: readonly LeaderboardEntry[],
    source: LeaderboardSource,
    highlightId?: string | null,
  ) => {
    boardView.innerHTML = `<div class="lb-board-head">${sourceBadgeMarkup(source)}</div>${leaderboardTableMarkup(entries, highlightId)}`
  }

  let submitted = false
  let submitting = false

  boardView.innerHTML = '<p class="lb-loading" role="status">正在加载排行榜…</p>'
  slot.innerHTML = '<div class="lb-slot-loading" role="status">正在同步排行榜…</div>'

  const board = ranked ? fetchLeaderboard() : Promise.resolve({ entries: readLocalLeaderboard(), source: 'local' as const })
  void board.then((result) => {
    if (!isActive()) return
    const proof = result.source === 'online' ? ranked : undefined
    renderBoard(result.entries, result.source)

    if (!qualifiesForLeaderboard(result.entries, candidate)) {
      const need = xpNeededForTop10(result.entries, candidate.xp)
      const hint = need > 0 ? `距第 10 名还差 ${need} XP` : '本局未进入前十'
      slot.innerHTML = `<div class="lb-miss">
        <span>${escapeHtml(hint)}</span>
        <button type="button" class="lb-view-btn">查看前十榜单</button>
      </div>`
      slot.querySelector<HTMLButtonElement>('.lb-view-btn')?.addEventListener('click', () => {
        switchTab('leaderboard')
      })
      return
    }

    const placement = expectedPlacement(result.entries, candidate) ?? result.entries.length + 1
    const savedName = loadSavedNickname()
    slot.innerHTML = `
      <form class="lb-form" novalidate>
        <div class="lb-form-head">
          <strong>预计进入前十 · 第 ${placement} 名</strong>
          ${sourceBadgeMarkup(result.source)}
        </div>
        <label for="lb-name">昵称（1–${NICKNAME_MAX} 字符）${result.source === 'online' ? ' · 提交后将上传本局操作记录，由服务器重演计分' : ''}</label>
        <div class="lb-field">
          <input
            id="lb-name"
            name="name"
            type="text"
            maxlength="${NICKNAME_MAX}"
            required
            autocomplete="nickname"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            enterkeyhint="done"
            placeholder="输入你的昵称"
            aria-invalid="false"
            data-error="lb-name-error"
            value="${escapeHtml(savedName)}"
          >
          <button type="submit" class="lb-submit">记入榜单</button>
        </div>
        <p id="lb-name-error" class="lb-error-msg" hidden></p>
        <p class="lb-feedback" role="status" aria-live="polite"></p>
      </form>`

    const form = slot.querySelector<HTMLFormElement>('.lb-form')!
    const input = form.querySelector<HTMLInputElement>('#lb-name')!
    const errorEl = form.querySelector<HTMLParagraphElement>('#lb-name-error')!
    const feedbackEl = form.querySelector<HTMLParagraphElement>('.lb-feedback')!
    const submitBtn = form.querySelector<HTMLButtonElement>('.lb-submit')!
    let hasEdited = false

    const showFieldError = (message: string | null) => {
      if (message) {
        input.setCustomValidity(message)
        input.setAttribute('aria-invalid', 'true')
        errorEl.textContent = message
        errorEl.hidden = false
        setErrorLink(input, errorEl.id, true)
      } else {
        input.setCustomValidity('')
        input.setAttribute('aria-invalid', 'false')
        errorEl.textContent = ''
        errorEl.hidden = true
        setErrorLink(input, errorEl.id, false)
      }
    }

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.isComposing) {
        e.preventDefault()
      }
    })

    input.addEventListener('input', () => {
      hasEdited = true
      feedbackEl.textContent = ''
      feedbackEl.classList.remove('is-error')
      const check = validateNickname(input.value)
      if (check.ok) {
        showFieldError(null)
      } else if (!errorEl.hidden) {
        showFieldError(check.error)
      } else {
        input.setCustomValidity(check.error)
      }
    })

    input.addEventListener('blur', () => {
      if (!hasEdited) return
      const check = validateNickname(input.value)
      showFieldError(check.ok ? null : check.error)
    })

    form.addEventListener('submit', (e) => {
      e.preventDefault()
      if (submitted || submitting) return
      hasEdited = true
      feedbackEl.textContent = ''
      feedbackEl.classList.remove('is-error')

      const check = validateNickname(input.value)
      if (!check.ok) {
        showFieldError(check.error)
        input.focus()
        return
      }
      showFieldError(null)
      saveNickname(check.value)
      input.value = check.value

      submitting = true
      submitBtn.disabled = true
      input.disabled = true
      submitBtn.textContent = proof ? '验证中…' : '提交中…'

      void submitLeaderboardScore({ ...candidate, name: check.value }, proof).then((res) => {
        if (!isActive()) return
        submitting = false
        if (!res.ok) {
          submitted = !!res.terminal
          input.disabled = submitted
          submitBtn.disabled = submitted
          submitBtn.textContent = res.terminal ? '无法提交' : '记入榜单'
          feedbackEl.textContent = res.error ?? '提交失败，请稍后重试'
          feedbackEl.classList.add('is-error')
          if (!res.terminal) input.focus()
          return
        }
        submitted = true
        renderBoard(res.entries, res.source, res.entryId)
        if (res.accepted && res.placement !== null) {
          const scopeText = res.source === 'online' ? '全服' : '本地'
          const fallback = proof && res.source === 'local' ? '未能确认全服成绩，' : ''
          const verified = res.entries.find(entry => entry.id === res.entryId)
          const score = verified ? ' · ' + verified.xp + ' XP' : ''
          slot.innerHTML = `<p class="lb-confirmed" role="status" aria-live="polite">${fallback}已记入${scopeText}排行榜第 ${res.placement} 名${score}</p>`
          switchTab('leaderboard')
        } else {
          slot.innerHTML = `<div class="lb-miss">
            <span role="status" aria-live="polite">榜单刚有新纪录，本局暂未进入前十</span>
            <button type="button" class="lb-view-btn">查看前十榜单</button>
          </div>`
          slot.querySelector<HTMLButtonElement>('.lb-view-btn')?.addEventListener('click', () => {
            switchTab('leaderboard')
          })
        }
      })
    })
  })
}
