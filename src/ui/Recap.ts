import { MATCH_TIME } from '../config/balance'
import type { Actor } from '../core/types'
import type { MatchHistory } from '../core/MatchHistory'
import './recap.css'

const plot = (values: Float64Array, y: (xp: number) => number) => {
  const segments = [`M0,${y(values[0])}`]
  for (let i = 1; i < values.length; i++) {
    if (values[i] !== values[i - 1]) segments.push(`H${i}V${y(values[i])}`)
  }
  return segments.join('') + 'H' + MATCH_TIME
}

export function recap(history: MatchHistory, ranks: Actor[]) {
  const player = history.series[0]
  const rival = ranks.find((a) => a.id)!
  const comparison = history.series[rival.id]
  const max = Math.max(10, history.peak, ...comparison)
  const y = (xp: number) => Math.round((1 - xp / max) * 86 + 5)
  const start = history.series[0][0]
  const isAssassin = history.role === 'assassin'
  const attempts = isAssassin ? history.slashes : history.shots
  const accuracy = attempts ? Math.round((history.hits / attempts) * 100) + '%' : '—'
  const detail = isAssassin
    ? `${history.hits} / ${history.slashes} 刀 · 命中 ${history.hitTargets} 人次`
    : `${history.hits} / ${history.shots} 箭`
  return `
    <section id="result-recap" class="recap result-view" role="tabpanel" aria-labelledby="tab-recap" hidden>
      <div class="metrics">
        <div>本局峰值<strong>${history.peak} XP</strong>${history.bestChain > 1
          ? `<small>最高 ${history.bestChain} 连杀 · 达成于 ${Math.floor(history.bestChainAt / 60)}:${String(history.bestChainAt % 60).padStart(2, '0')}</small>`
          : ''}</div>
        <div>命中率<strong>${accuracy}</strong><small>${detail}</small></div>
        <div>拾取能力球<strong>${history.powers} 个</strong>${history.deflections
          ? `<small>弹反 ${history.deflections} 次 · 回箭命中 ${history.returnHits} 次</small>`
          : ''}</div>
      </div>
      <p class="calculation">初始 ${start}　＋ 获得 ${history.earned}　− 阵亡损失 ${history.lost}　＝ <b>${player[MATCH_TIME]} XP</b></p>
      <div class="legend"><b>你的经验</b><b>${rival.name}的经验</b><span>阵亡</span></div>
      <div class="curve">
        <svg aria-label="逐秒经验曲线" viewBox="0 0 ${MATCH_TIME} 100" preserveAspectRatio="none">
          ${history.deaths.map((second) => `<path class="loss" d="M${second} 0V100"/>`).join('')}
          <path class="rival" d="${plot(comparison, y)}"/>
          <path class="score-line" d="${plot(player, y)}"/>
        </svg>
      </div>
      <input type="range" aria-label="回看本局经验" min="0" max="${MATCH_TIME}" step="1" value="${MATCH_TIME}">
      <output aria-live="polite"></output>
    </section>`
}

export function bindRecap(panel: HTMLDialogElement, history: MatchHistory, ranks: Actor[]) {
  const summary = panel.querySelector<HTMLElement>('.recap')!
  const slider = summary.querySelector('input')!
  const rival = ranks.find((a) => a.id)!
  const update = () => {
    const n = slider.valueAsNumber
    const clock = Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
    summary.style.setProperty('--cursor', (n / MATCH_TIME) * 100 + '%')
    summary.querySelector('output')!.textContent =
      `${clock}　你 ${history.series[0][n]} XP　·　${rival.name} ${history.series[rival.id][n]} XP`
  }
  slider.oninput = update
  update()

  const tabs = Array.from(panel.querySelectorAll<HTMLButtonElement>('.result-tabs [role="tab"]'))
  const views = tabs.map((tab) => panel.querySelector<HTMLElement>('#' + tab.getAttribute('aria-controls'))!)
  tabs.forEach((tab, index) => {
    tab.onclick = () => {
      tabs.forEach((button, i) => {
        const selected = i === index
        button.setAttribute('aria-selected', String(selected))
        button.tabIndex = selected ? 0 : -1
        views[i].hidden = !selected
      })
    }
    tab.onkeydown = (event) => {
      let next: number
      switch (event.key) {
        case 'ArrowRight': next = (index + 1) % tabs.length; break
        case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break
        case 'Home': next = 0; break
        case 'End': next = tabs.length - 1; break
        default: return
      }
      event.preventDefault()
      tabs[next].focus()
      tabs[next].click()
    }
  })
}
