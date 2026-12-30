import {
  ASSASSIN_COOLDOWN, ASSASSIN_DAMAGE, ASSASSIN_RANGE, ASSASSIN_SPEEDS,
  BASE_HP, CLAW_BONUS, COOLDOWN, FULL_CHARGE_BONUS, MATCH_TIME, MAX_CHARGE, PROTECTION, RESPAWN, SPEEDS,
} from '../config/balance'
import { powerGuide, powerSummary } from './PowerGuide'
import type { Actor, Role } from '../core/types'
import { fetchLeaderboard, type LeaderboardCandidate } from '../core/leaderboard'
import { rng } from '../core/math'
import { media } from '../media'
import { bellCooldown } from '../core/Courtyard'
import { secondsOnFilm } from '../core/Reel'
import { stepCooldown, stepLength } from '../core/Footing'
import { icon } from './icons'
import type { MatchHistory } from '../core/MatchHistory'
import { recap } from './Recap'
import { bindResultsLeaderboard, leaderboardDialogMarkup } from './Leaderboard'
import { QUALITY_MODES, type QualityMode } from '../scene/Quality'

const speedStep = (ASSASSIN_SPEEDS[1] - ASSASSIN_SPEEDS[0]).toFixed(2)
const bowEmblem = `<svg aria-hidden="true" viewBox="0 0 36 36"><path d="M9 6Q27 18 9 30"/><path d="M9 6V30" opacity=".45"/><path d="M6 18H29"/><path d="M24 13L30 18L24 23"/></svg>`
const daggersEmblem = `<svg aria-hidden="true" viewBox="0 0 36 36"><path d="M7 29L27 7M22 7H27V12M9 21L15 27"/><path d="M29 29L9 7M14 7H9V12M27 21L21 27"/></svg>`

export interface Settings {
  volume: number
  muted: boolean
  sensitivity: number
  quality: QualityMode
}

export class Screens {
  private home = document.querySelector<HTMLElement>('#home')!
  private panel = document.querySelector<HTMLDialogElement>('#panel')!
  private codex = document.querySelector<HTMLDialogElement>('#codex')!
  private roleSelect = document.querySelector<HTMLDialogElement>('#role-select')!
  private leaderboard = document.querySelector<HTMLDialogElement>('#leaderboard')!
  private resultsGeneration = 0
  private leaderboardGeneration = 0
  private sound = this.home.querySelector<HTMLButtonElement>('[data-action=sound]')!
  private full = this.home.querySelector<HTMLButtonElement>('[data-action=fullscreen]')!
  constructor(
    readonly settings: Settings,
    action: (type: string, role?: Role) => void,
  ) {
    // Resolve against the page before CSS can resolve it relative to assets/.
    const portraits = new URL(media('/art/roles.webp'), document.baseURI)
    this.roleSelect.style.setProperty('--portraits', `url("${portraits.href}")`)
    const random = rng(94)
    this.home.querySelector('.atmosphere')!.innerHTML = Array.from(
      { length: 38 },
      () =>
        `<i style="left:${random() * 100}%;top:${random() * 100}%;animation-delay:-${random() * 12}s;animation-duration:${6 + random() * 7}s"></i>`,
    ).join('')
    document.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest('button')
      const key = btn?.dataset.action
      if (!key) return
      if (key === 'fullscreen') {
        const change = document.fullscreenElement
          ? document.exitFullscreen()
          : document.documentElement.requestFullscreen()
        change.catch(() => {
          this.full.title = '当前环境不支持全屏'
        })
      } else if (key === 'guide') this.guide()
      else if (key === 'close') btn.closest('dialog')?.close()
      else if (key === 'pick-role') {
        const role = btn.dataset.role as Role | undefined
        if (role === 'archer' || role === 'assassin') action(key, role)
      } else action(key)
    })
    this.panel.oncancel = (e) => {
      if (this.home.hidden) {
        e.preventDefault()
        if (this.panel.querySelector('#sensitivity')) action('resume')
      }
    }
    this.panel.onchange = (e) => {
      const target = e.target as HTMLSelectElement
      if (target.id !== 'quality') return
      const choice = QUALITY_MODES.find((mode) => mode.value === target.value)
      if (!choice) return
      settings.quality = choice.value
      action('quality')
    }
    this.panel.oninput = (e) => {
      const target = e.target as HTMLInputElement
      if (target.id === 'sensitivity') {
        settings.sensitivity = target.valueAsNumber
        this.panel.querySelector('output')!.value = settings.sensitivity.toFixed(2)
        action('sensitivity')
      } else if (target.id === 'volume') {
        settings.volume = target.valueAsNumber
        this.panel.querySelector<HTMLOutputElement>('#loudness')!.value =
          Math.round(settings.volume * 100) + '%'
        action('volume')
      }
    }
    document.addEventListener('fullscreenchange', () => this.refresh())
    this.full.hidden = !document.fullscreenEnabled
    this.refresh()
  }

  refresh() {
    const muted = this.settings.muted
    this.sound.innerHTML = icon(muted ? 'muted' : 'sound')
    this.sound.ariaLabel = this.sound.title = muted ? '开启音效' : '关闭音效'
    this.full.innerHTML = icon(document.fullscreenElement ? 'shrink' : 'fullscreen')
    this.full.ariaLabel = this.full.title = document.fullscreenElement ? '退出全屏' : '全屏'
    const toggle = this.panel.querySelector<HTMLButtonElement>('[data-action=sound]')
    if (toggle) {
      toggle.innerHTML = icon(muted ? 'muted' : 'sound') + (muted ? '已关闭' : '已开启')
      toggle.ariaPressed = String(!muted)
    }
  }

  showHome() {
    this.resultsGeneration++
    this.leaderboardGeneration++
    this.roleSelect.close()
    this.roleSelect.replaceChildren()
    this.leaderboard.close()
    this.leaderboard.replaceChildren()
    this.panel.close()
    this.panel.replaceChildren()
    this.home.hidden = false
  }

  playing() {
    this.resultsGeneration++
    this.leaderboardGeneration++
    this.roleSelect.close()
    this.roleSelect.replaceChildren()
    this.leaderboard.close()
    this.leaderboard.replaceChildren()
    this.panel.close()
    this.panel.replaceChildren()
    this.home.hidden = true
  }

  showLeaderboard() {
    const token = ++this.leaderboardGeneration
    this.leaderboard.innerHTML = leaderboardDialogMarkup([], 'online', true)
    if (!this.leaderboard.open) this.leaderboard.showModal()
    void fetchLeaderboard().then((result) => {
      if (token !== this.leaderboardGeneration || !this.leaderboard.open) return
      this.leaderboard.innerHTML = leaderboardDialogMarkup(
        result.entries,
        result.source,
        false,
        result.error,
      )
    })
  }

  selectRole() {
    const archerMin = SPEEDS.at(-1)!.toFixed(2)
    const archerMax = SPEEDS[0].toFixed(2)
    const assassinMin = ASSASSIN_SPEEDS[0].toFixed(2)
    const assassinMax = ASSASSIN_SPEEDS.at(-1)!.toFixed(2)
    this.roleSelect.innerHTML = `
      <h2 id="role-select-title">选择角色</h2>
      <button class="close" data-action="close" aria-label="关闭">${icon('close')}</button>
      <div class="role-select">
        <button type="button" class="role-card role-archer" data-action="pick-role" data-role="archer" aria-label="以弓箭手出战" aria-describedby="archer-info">
          <span class="role-art" aria-hidden="true"></span>
          <div class="role-head">
            <span class="role-icon">${bowEmblem}</span>
            <strong>弓箭手</strong><small>远程蓄力</small>
          </div>
          <div class="role-info" id="archer-info">
            <p class="role-control">按住左键蓄力，松开发射，Q 收弓</p>
            <dl class="role-stats">
              <div><dt>基础生命</dt><dd>${BASE_HP} ♥</dd></div>
              <div><dt>攻击方式</dt><dd>远程弓箭</dd></div>
              <div><dt>伤害</dt><dd>轻射 1 · 满蓄 ${1 + FULL_CHARGE_BONUS} · 满蓄＋锐爪 ${1 + FULL_CHARGE_BONUS + CLAW_BONUS}</dd></div>
              <div><dt>节奏</dt><dd>${COOLDOWN.toFixed(2)}s 冷却 · ${MAX_CHARGE}s 蓄满</dd></div>
              <div><dt>移速</dt><dd>${archerMax} → ${archerMin} m/s</dd></div>
            </dl>
            <p class="role-growth">升级回满生命，体型增大，移速略降</p>
          </div>
          <span class="role-cta">以弓箭手出战</span>
        </button>
        <button type="button" class="role-card role-assassin" data-action="pick-role" data-role="assassin" aria-label="以刺客出战" aria-describedby="assassin-info">
          <span class="role-art" aria-hidden="true"></span>
          <div class="role-head">
            <span class="role-icon">${daggersEmblem}</span>
            <strong>刺客</strong><small>新手推荐 · 双刃近战</small>
          </div>
          <div class="role-info" id="assassin-info">
            <p class="role-control">按住左键连砍，迎箭点按可弹反</p>
            <dl class="role-stats">
              <div><dt>基础生命</dt><dd>${BASE_HP} ♥</dd></div>
              <div><dt>攻击方式</dt><dd>双刃顺劈 · ${ASSASSIN_RANGE} m</dd></div>
              <div><dt>伤害</dt><dd>${ASSASSIN_DAMAGE}（锐爪 ${ASSASSIN_DAMAGE + CLAW_BONUS}）</dd></div>
              <div><dt>节奏</dt><dd>${ASSASSIN_COOLDOWN.toFixed(2)}s 冷却 · 不减速</dd></div>
              <div><dt>移速</dt><dd>${assassinMin} → ${assassinMax} m/s</dd></div>
            </dl>
            <p class="role-growth">升级回满生命，体型不变，每级提速 ${speedStep} m/s</p>
          </div>
          <span class="role-cta">以刺客出战</span>
        </button>
      </div>`
    if (!this.roleSelect.open) this.roleSelect.showModal()
  }

  private modal(title: string, content: string) {
    this.panel.innerHTML = `<h2>${title}</h2>${content}`
    this.panel.showModal()
  }

  showPowers(player?: Actor) {
    this.codex.innerHTML = powerGuide(player)
    this.codex.showModal()
  }

  private guide() {
    this.modal(
      '玩法指南',
      `
      <button class="close" data-action="close" aria-label="关闭">${icon('close')}</button>
      <div class="guide">
        <section>
        <p><strong>8 人混战 · 5 分钟</strong>　结束时经验最高者获胜（7 名 AI 均为弓箭手）。</p>
        <p>靠近水晶自动拾取，击败对手可抢走掉落的水晶。<strong>升级立即回满生命</strong>：弓箭手体型变大、移速略降；<strong>刺客体型不变，每级提速 ${speedStep} m/s</strong>。</p>
        <p><strong>弓箭手：</strong>轻点左键近射，按住 ${MAX_CHARGE} 秒，准星变金后松手，造成 ${1 + FULL_CHARGE_BONUS} 点伤害，有锐利之爪时为 ${1 + FULL_CHARGE_BONUS + CLAW_BONUS} 点。蓄力时按 Q 收弓，松开左键不会射箭。<strong>刺客：</strong>双刃可顺劈前方 ${ASSASSIN_RANGE} 米内的对手，准星变金时有目标进入范围。按住左键每隔 ${ASSASSIN_COOLDOWN.toFixed(2)} 秒出刀，出刀不减速、松手不补刀。</p>
        <p><strong>Shift 闪步</strong>　沿移动方向冲出 ${stepLength.toFixed(1)} 米，原地按则后撤。冷却 ${stepCooldown} 秒。闪步期间仍会受伤，可以保持拉弓。</p>
        <p><strong>空格跳跃</strong>　跃起约 2.2 米，上半身超过石墙，但脚底低于墙顶、身体始终受墙体阻挡，不能翻墙。</p>
        <p><strong>破势与弹反</strong>　满蓄箭穿透护甲时会击退对手、打断蓄力。刺客面对来箭，在即将中箭时点按左键，可将一支箭弹回，命中造成 1 点伤害。持续连砍不会重复弹反。</p>
        <p><strong>满弓引晶</strong>　对准蓝水晶发射满蓄箭，一箭最多牵回三颗。别急着拐弯，石墙会切断牵引，对手也能中途截走。</p>
        <p>阵亡后 ${RESPAWN} 秒重生，经验重置为 10。重生保护持续 ${PROTECTION} 秒，放箭或出刀会提前解除。</p>
        <p><strong>按住 M 放大全图</strong>　上方为北。青色箭头是你，金色皇冠标出榜首。登顶后，所有人都能看到你的位置。小地图显示全图存活对手：视线内亮红，遮挡或远处暗红半透明。</p>
        </section>
        <section>
        <h3>能力球</h3>
        <div class="powers">${powerSummary()}</div>
        <p>小地图显示全场能力球，按住 M 放大查看图案。走进球体即可拾取。按日轮、鹿角和弯月寻找三座广场。</p>
        <p><strong>鸣钟夺晶</strong>　用箭射中或用刀击打旗帜下的铜盘。三枚水晶会飞向广场中央，谁都能抢。同一广场的铜盘共用 ${bellCooldown} 秒冷却。</p>
        <p><strong>回看摄影</strong>　按 H 精简界面，P 定格最近 ${secondsOnFilm} 秒。拖动时间轴回看，空格播放，方向键逐帧，按 P 返回。</p>
        <button class="guide-more" data-action="codex">查看增益图鉴</button>
        </section>
      </div>
      <button class="action" data-action="close"><span>知道了</span></button>`,
    )
  }

  pause(ready=true) {
    this.modal(
      '游戏暂停',
      `
      <label for="sensitivity">鼠标灵敏度 <output>${this.settings.sensitivity.toFixed(2)}</output></label>
      <input id="sensitivity" type="range" min="0.25" max="2.5" step="0.05" value="${this.settings.sensitivity}">
      <label for="volume">音量 <output id="loudness">${Math.round(this.settings.volume * 100)}%</output></label>
      <input id="volume" type="range" min="0" max="1" step="0.01" value="${this.settings.volume}">
      <label for="quality">画质</label>
      <select id="quality">
        ${QUALITY_MODES.map((mode) => `<option value="${mode.value}"${mode.value === this.settings.quality ? ' selected' : ''}>${mode.label}</option>`).join('')}
      </select>
      <div class="sound-line">游戏音效<button data-action="sound"></button></div>
      <button class="action" data-action="resume"><span>继续游戏</span></button>
      <div class="menu-links">
        ${ready?'<button class="link" data-action="camera">回看摄影 <kbd>P</kbd></button>':''}
        <button class="link" data-action="codex">增益图鉴</button>
        <button class="link" data-action="exit">退出本局</button>
      </div>`,
    )
    this.refresh()
  }

  results(ranks: Actor[], history: MatchHistory) {
    const token = ++this.resultsGeneration
    const player = ranks.find((a) => !a.id)!
    const rank = ranks.indexOf(player) + 1
    const candidate: Omit<LeaderboardCandidate, 'name'> = {
      role: player.role,
      xp: player.xp,
      level: player.level,
      kills: player.kills,
      deaths: player.deaths,
      rank,
      scoreTime: Math.round(Math.min(MATCH_TIME, Math.max(0, player.scoreTime)) * 100) / 100,
    }
    this.modal(
      rank === 1 ? '夺得冠军' : `本局第 ${rank} 名`,
      `
      <div class="result-tabs" role="tablist" aria-label="结算视图">
        <button type="button" role="tab" aria-selected="true" data-tab="standings" aria-controls="result-standings">本局排名</button>
        <button type="button" role="tab" aria-selected="false" data-tab="recap" aria-controls="result-recap">战局回顾</button>
        <button type="button" role="tab" aria-selected="false" data-tab="leaderboard" aria-controls="result-leaderboard">排行榜</button>
      </div>
      <div id="result-standings" class="result-view" role="tabpanel">
        <table>
        <thead><tr><th>排名</th><th>选手</th><th>等级</th><th>击杀</th><th>阵亡</th><th>经验</th></tr></thead>
        <tbody>${ranks.map((a, i) => `<tr class="${a.id === 0 ? 'me' : ''}"><td>${i === 0 ? icon('crown') : i + 1}</td><td>${a.name}</td><td>Lv.${a.level}</td><td>${a.kills}</td><td>${a.deaths}</td><td>${a.xp} XP</td></tr>`).join('')}</tbody>
        </table>
      </div>
      ${recap(history, ranks)}
      <section id="result-leaderboard" class="lb-board result-view" role="tabpanel" hidden></section>
      <div class="lb-result-slot"></div>
      <div class="result-actions"><button class="link" data-action="exit">返回首页</button>
      <button class="link" data-action="camera">回看摄影</button>
      <button class="action" data-action="play"><span>再来一局</span></button></div>`,
    )
    const recapEl = this.panel.querySelector<HTMLElement>('.recap')
    if (recapEl) {
      recapEl.id = 'result-recap'
      recapEl.classList.add('result-view')
      recapEl.setAttribute('role', 'tabpanel')
    }
    bindResultsLeaderboard(
      this.panel,
      history,
      ranks,
      candidate,
      () => token === this.resultsGeneration && this.panel.open,
    )
  }

  fail() {
    this.modal(
      '无法加载战场',
      '<p>请确认已开启 WebGL 硬件加速，然后刷新页面重试。</p><button class="link" data-action="close">关闭</button>',
    )
  }
}
