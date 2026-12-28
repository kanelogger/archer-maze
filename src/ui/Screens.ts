import {
  ASSASSIN_COOLDOWN, ASSASSIN_DAMAGE, ASSASSIN_RANGE, ASSASSIN_SPEEDS,
  BASE_HP, CLAW_BONUS, COOLDOWN, MAX_CHARGE, PROTECTION, RESPAWN, SPEEDS,
} from '../config/balance'
import { powerGuide, powerSummary } from './PowerGuide'
import type { Actor, Role } from '../core/types'
import { rng } from '../core/math'
import { icon } from './icons'
import type { MatchHistory } from '../core/MatchHistory'
import { bindRecap, recap } from './Recap'

const bowEmblem = `<svg aria-hidden="true" viewBox="0 0 36 36"><path d="M9 6Q27 18 9 30"/><path d="M9 6V30" opacity=".45"/><path d="M6 18H29"/><path d="M24 13L30 18L24 23"/></svg>`
const daggersEmblem = `<svg aria-hidden="true" viewBox="0 0 36 36"><path d="M7 29L27 7M22 7H27V12M9 21L15 27"/><path d="M29 29L9 7M14 7H9V12M27 21L21 27"/></svg>`

export interface Settings {
  volume: number
  muted: boolean
  sensitivity: number
}

export class Screens {
  private home = document.querySelector<HTMLElement>('#home')!
  private panel = document.querySelector<HTMLDialogElement>('#panel')!
  private codex = document.querySelector<HTMLDialogElement>('#codex')!
  private roleSelect = document.querySelector<HTMLDialogElement>('#role-select')!
  private sound = this.home.querySelector<HTMLButtonElement>('[data-action=sound]')!
  private full = this.home.querySelector<HTMLButtonElement>('[data-action=fullscreen]')!
  constructor(
    readonly settings: Settings,
    action: (type: string, role?: Role) => void,
  ) {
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
    this.roleSelect.close()
    this.roleSelect.replaceChildren()
    this.panel.close()
    this.panel.replaceChildren()
    this.home.hidden = false
  }

  playing() {
    this.roleSelect.close()
    this.roleSelect.replaceChildren()
    this.panel.close()
    this.panel.replaceChildren()
    this.home.hidden = true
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
        <button type="button" class="role-card role-archer" data-action="pick-role" data-role="archer">
          <div class="role-head">
            <span class="role-icon">${bowEmblem}</span>
            <div><strong>弓箭手</strong><small>Archer · 远程蓄力</small></div>
          </div>
          <dl class="role-stats">
            <div><dt>基础生命</dt><dd>${BASE_HP} ♥</dd></div>
            <div><dt>攻击方式</dt><dd>远程弓箭</dd></div>
            <div><dt>伤害</dt><dd>1（锐爪 ${1 + CLAW_BONUS}）</dd></div>
            <div><dt>节奏</dt><dd>${COOLDOWN.toFixed(2)}s 冷却 · ${MAX_CHARGE}s 蓄满</dd></div>
            <div><dt>移速</dt><dd>${archerMax} → ${archerMin} m/s</dd></div>
          </dl>
          <p class="role-growth"><b>成长：</b>升级回满血，体型变大（1.00×→1.50×），移速略降。</p>
          <p class="role-control">轻点近射，按住左键蓄力、松开发射</p>
          <span class="role-cta">以弓箭手出战</span>
        </button>
        <button type="button" class="role-card role-assassin" data-action="pick-role" data-role="assassin">
          <div class="role-head">
            <span class="role-icon">${daggersEmblem}</span>
            <div><strong>刺客</strong><small>Assassin · 双刃近战</small></div>
          </div>
          <dl class="role-stats">
            <div><dt>基础生命</dt><dd>${BASE_HP} ♥</dd></div>
            <div><dt>攻击方式</dt><dd>双匕首顺劈（${ASSASSIN_RANGE}m）</dd></div>
            <div><dt>伤害</dt><dd>${ASSASSIN_DAMAGE}（锐爪 ${ASSASSIN_DAMAGE + CLAW_BONUS}）</dd></div>
            <div><dt>节奏</dt><dd>${ASSASSIN_COOLDOWN.toFixed(2)}s 冷却 · 不减速</dd></div>
            <div><dt>移速</dt><dd>${assassinMin} → ${assassinMax} m/s</dd></div>
          </dl>
          <p class="role-growth"><b>成长：</b>升级回满血，升级不变大、反而提速（恒定 1.00×，每级 +3%）。</p>
          <p class="role-control">左键点击出刀，按住自动连砍（松手不补刀）</p>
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
        <p>靠近水晶自动拾取，击败对手可抢走掉落的水晶。<strong>升级立即回满生命</strong>：弓箭手体型变大、移速略降；<strong>刺客升级不变大、反而提速</strong>（每级 +3%）。</p>
        <p><strong>弓箭手：</strong>轻点左键近射，按住 ${MAX_CHARGE} 秒蓄满松手远射。<strong>刺客：</strong>双匕首近战顺劈，按下或按住左键按 ${ASSASSIN_COOLDOWN.toFixed(2)} 秒冷却连砍，出刀不减速、松手不补刀。</p>
        <p>阵亡后 ${RESPAWN} 秒重生，经验重置为 10。重生保护持续 ${PROTECTION} 秒，放箭或出刀会提前解除。</p>
        <p><strong>按住 M 放大全图</strong>　上方为北。青色箭头是你，金色皇冠标出榜首。登顶后，所有人都能看到你的位置。红点是可见对手。</p>
        </section>
        <section>
        <h3>能力球</h3>
        <div class="powers">${powerSummary()}</div>
        <p>走进能力球即可拾取。沿外墙可以绕场一圈，外环和岔路都有补给。按日轮、鹿角和弯月寻找三座广场。</p>
        <button class="guide-more" data-action="codex">查看增益图鉴</button>
        </section>
      </div>
      <button class="action" data-action="close"><span>知道了</span></button>`,
    )
  }

  pause() {
    this.modal(
      '游戏暂停',
      `
      <label for="sensitivity">鼠标灵敏度 <output>${this.settings.sensitivity.toFixed(2)}</output></label>
      <input id="sensitivity" type="range" min="0.25" max="2.5" step="0.05" value="${this.settings.sensitivity}">
      <label for="volume">音量 <output id="loudness">${Math.round(this.settings.volume * 100)}%</output></label>
      <input id="volume" type="range" min="0" max="1" step="0.01" value="${this.settings.volume}">
      <div class="sound-line">游戏音效<button data-action="sound"></button></div>
      <button class="action" data-action="resume"><span>继续游戏</span></button>
      <div class="menu-links">
        <button class="link" data-action="codex">增益图鉴</button>
        <button class="link" data-action="exit">退出本局</button>
      </div>`,
    )
    this.refresh()
  }

  results(ranks: Actor[], history: MatchHistory) {
    const rank = ranks.findIndex((a) => !a.id) + 1
    this.modal(
      rank === 1 ? '夺得冠军' : `本局第 ${rank} 名`,
      `
      <table>
      <thead><tr><th>排名</th><th>选手</th><th>等级</th><th>击杀</th><th>阵亡</th><th>经验</th></tr></thead>
      <tbody>${ranks.map((a, i) => `<tr class="${a.id === 0 ? 'me' : ''}"><td>${i === 0 ? icon('crown') : i + 1}</td><td>${a.name}</td><td>Lv.${a.level}</td><td>${a.kills}</td><td>${a.deaths}</td><td>${a.xp} XP</td></tr>`).join('')}</tbody>
      </table>
      ${recap(history, ranks)}
      <button class="swap" aria-expanded="false">战局回顾</button>
      <div class="result-actions"><button class="link" data-action="exit">返回首页</button>
      <button class="action" data-action="play"><span>再来一局</span></button></div>`,
    )
    bindRecap(this.panel, history, ranks)
  }

  fail() {
    this.modal(
      '无法加载战场',
      '<p>请确认已开启 WebGL 硬件加速，然后刷新页面重试。</p><button class="link" data-action="close">关闭</button>',
    )
  }
}
