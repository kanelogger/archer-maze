import { POWERS } from '../config/balance'
import type { Actor, Power } from '../core/types'
import { rng } from '../core/math'
import { icon } from './icons'
import type { MatchHistory } from '../core/MatchHistory'
import { bindRecap, recap } from './Recap'

const abilities: Record<Power, string> = {
  claw: '每箭造成 2 点伤害',
  growth: '生命上限 +1，回复 1 点',
  armor: '获得 3 点护甲，持续 10 秒',
  speed: '移速提高 30%，持续 10 秒',
  heal: '回复 3 点生命',
  leopard: '立即回满生命',
}

export interface Settings {
  volume: number
  muted: boolean
  sensitivity: number
}

export class Screens {
  private home = document.querySelector<HTMLElement>('#home')!
  private panel = document.querySelector<HTMLDialogElement>('#panel')!
  private sound = this.home.querySelector<HTMLButtonElement>('[data-action=sound]')!
  private full = this.home.querySelector<HTMLButtonElement>('[data-action=fullscreen]')!
  constructor(
    readonly settings: Settings,
    action: (type: string) => void,
  ) {
    const random = rng(94)
    this.home.querySelector('.atmosphere')!.innerHTML = Array.from(
      { length: 38 },
      () =>
        `<i style="left:${random() * 100}%;top:${random() * 100}%;animation-delay:-${random() * 12}s;animation-duration:${6 + random() * 7}s"></i>`,
    ).join('')
    document.addEventListener('click', (e) => {
      const key = (e.target as Element).closest('button')?.dataset.action
      if (!key) return
      if (key === 'fullscreen') {
        const change = document.fullscreenElement
          ? document.exitFullscreen()
          : document.documentElement.requestFullscreen()
        change.catch(() => {
          this.full.title = '当前环境不支持全屏'
        })
      } else if (key === 'guide') this.guide()
      else if (key === 'close') this.panel.close()
      else action(key)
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
    this.panel.close()
    this.panel.replaceChildren()
    this.home.hidden = false
  }

  playing() {
    this.panel.close()
    this.panel.replaceChildren()
    this.home.hidden = true
  }

  private modal(title: string, content: string) {
    this.panel.innerHTML = `<h2>${title}</h2>${content}`
    this.panel.showModal()
  }

  private guide() {
    this.modal(
      '玩法指南',
      `
      <button class="close" data-action="close" aria-label="关闭">${icon('close')}</button>
      <div class="guide">
        <section>
        <p><strong>8 人混战 · 5 分钟</strong>　结束时经验最高者获胜。</p>
        <p>靠近水晶自动拾取。击败对手，抢走掉落的水晶。等级越高，体型越大、移动越慢。</p>
        <p>轻点左键近射，按住 0.9 秒蓄满，松手远射。蓄力增加射程，伤害不变。</p>
        <p>阵亡后 2 秒重生，经验重置为 10。重生保护持续 3 秒，放箭会提前解除。</p>
        <p><strong>按住 M 放大全图</strong>　上方为北。青色箭头是你，金色皇冠标出榜首。登顶后，所有人都能看到你的位置。红点是可见对手。</p>
        </section>
        <section>
        <h3>能力球</h3><div class="powers">
        ${(Object.keys(abilities) as Power[])
          .map(
            (k) =>
              `<div style="color:${POWERS[k].color}">${icon(k)}<div><b>${POWERS[k].name}</b><small>${abilities[k]}</small></div></div>`,
          )
          .join('')}
        </div>
        <p>放大地图，按日轮、鹿角和弯月寻找三座广场。爪和生长持续到阵亡。重复能力或满血时的治疗球会折算为 2 XP。</p>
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
      <button class="link" data-action="exit">退出本局</button>`,
    )
    this.refresh()
  }

  results(ranks: Actor[], history: MatchHistory) {
    const rank = ranks.findIndex((a) => !a.id) + 1
    this.modal(
      rank === 1 ? '夺得冠军' : `本局第 ${rank} 名`,
      `
      <table>
      <thead><tr><th>排名</th><th>弓箭手</th><th>等级</th><th>击杀</th><th>阵亡</th><th>经验</th></tr></thead>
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
