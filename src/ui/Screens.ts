import {
  ASSASSIN_COOLDOWN, ASSASSIN_DAMAGE, ASSASSIN_RANGE, ASSASSIN_SPEEDS,
  BASE_HP, CLAW_BONUS, COOLDOWN, FULL_CHARGE_BONUS, MAX_CHARGE, PROTECTION, RESPAWN, SPEEDS, STEP,
} from '../config/balance'
import { powerGuide, powerSummary } from './PowerGuide'
import type { Actor, Role } from '../core/types'
import { rng } from '../core/math'
import { media } from '../media'
import { bellCooldown } from '../core/Courtyard'
import { secondsOnFilm } from '../core/Reel'
import { stepCooldown, stepLength } from '../core/Footing'
import { wallGrace } from '../core/WallStep'
import { drills, type Drill } from '../core/Drills'
import { icon } from './icons'
import type { MatchHistory } from '../core/MatchHistory'
import { bindRecap, recap } from './Recap'
import { QUALITY_MODES, type QualityMode } from '../scene/Quality'

const speedStep = (ASSASSIN_SPEEDS[1] - ASSASSIN_SPEEDS[0]).toFixed(2)
const filmIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h5l1.5-2h5L16 6h5v14H3Z"/><circle cx="12" cy="13" r="4"/></svg>'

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
  private sound = this.home.querySelector<HTMLButtonElement>('[data-action=sound]')!
  private full = this.home.querySelector<HTMLButtonElement>('[data-action=fullscreen]')!
  constructor(
    readonly settings: Settings,
    action: (type: string, role?: Role) => void,
  ) {
    // Resolve against the page before CSS can resolve it relative to assets/.
    const portraits = new URL(media('/art/roles.webp'), document.baseURI)
    this.roleSelect.style.setProperty('--portraits', `url("${portraits.href}")`)
    this.roleSelect.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
      const role = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? 'archer'
        : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 'assassin' : ''
      if (!role) return
      event.preventDefault()
      this.roleSelect.querySelector<HTMLButtonElement>(`[data-role="${role}"]`)?.focus()
    })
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
    this.closePanels()
    this.home.hidden = false
  }

  playing() {
    this.closePanels()
    this.home.hidden = true
  }

  private closePanels() {
    this.roleSelect.close()
    this.roleSelect.replaceChildren()
    this.panel.close()
    this.panel.replaceChildren()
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
        <button type="button" class="role-card role-archer" data-action="pick-role" data-role="archer" aria-label="以弓箭手出战" aria-describedby="archer-info" autofocus>
          <span class="role-art" aria-hidden="true"></span>
          <div class="role-head">
            <span class="role-icon">${icon('recurve')}</span>
            <strong>弓箭手</strong><small>远程蓄力</small>
          </div>
          <div class="role-info" id="archer-info">
            <p class="role-control">按住左键蓄力，松开发射 <kbd>Shift</kbd> 收弓</p>
            <dl class="role-stats">
              <div><dt>基础生命</dt><dd>${BASE_HP} ${icon('heart')}</dd></div>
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
            <span class="role-icon">${icon('paired')}</span>
            <strong>刺客</strong><small>新手推荐 · 双刃近战</small>
          </div>
          <div class="role-info" id="assassin-info">
            <p class="role-control">按住左键连砍，迎箭点按可弹反</p>
            <dl class="role-stats">
              <div><dt>基础生命</dt><dd>${BASE_HP} ${icon('heart')}</dd></div>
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
    this.panel.setAttribute('aria-labelledby', 'panel-title')
    this.panel.innerHTML = `<h2 id="panel-title">${title}</h2>${content}`
    this.panel.showModal()
  }

  showPowers(player?: Actor) {
    this.codex.innerHTML = powerGuide(player)
    this.codex.showModal()
  }

  drills(completed: ReadonlySet<Drill>) {
    const cards = (Object.keys(drills) as Drill[]).map((id,i)=>{
      const d=drills[id]
      const role=d.role==='archer'?'弓箭手':'刺客'
      if(id==='lantern')return `<button class="drill extra" data-action="drill-lantern" aria-label="${d.title}">
        <img src="${media('/art/drill-lantern.webp')}" alt="">
        <b>${d.title}</b><span>${d.mission}</span>
        <strong>${completed.has(id)?'已完成':'远射挑战'} ${icon('recurve')}</strong></button>`
      return `<button class="drill" data-action="drill-${id}" aria-label="${d.title}">
        <img src="${media('/art/drill-'+id+'.webp')}" alt="">
        <span class="drill-role">${icon(d.role==='archer'?'recurve':'paired')}${role}</span>
        <span class="drill-copy">
          <span class="drill-number">0${i+1} <i></i> ${completed.has(id)?'已完成':'演练'}</span>
          <b>${d.title}</b>
          <span>${d.mission}</span>
          <span class="drill-key">${d.keys}</span>
        </span>
      </button>`
    })
    this.modal('战技演练',`<button class="close" data-action="close" aria-label="关闭">${icon('close')}</button>
      <div class="drill-list">${cards.join('')}</div>
      <p class="drill-explain"><strong>已完成 ${completed.size} / ${cards.length}</strong>　可看示范，按 <kbd>R</kbd> 重试。演练不影响对局成绩。</p>`)
  }

  private guide() {
    this.modal(
      '玩法指南',
      `
      <button class="close" data-action="close" aria-label="关闭">${icon('close')}</button>
      <div class="guide" tabindex="0" role="region" aria-label="操作与规则">
        <section>
        <p><strong>8 人混战 · 5 分钟</strong>　与 7 名 AI 弓箭手争夺水晶，结束时经验最高者获胜。靠近水晶自动拾取，击败对手还能抢走掉落的水晶。</p>
        <p><strong>弓箭手</strong>　轻点左键近射。按住 ${MAX_CHARGE} 秒，准星变金后松手，造成 ${1 + FULL_CHARGE_BONUS} 点伤害，持锐利之爪时为 ${1 + FULL_CHARGE_BONUS + CLAW_BONUS} 点。按 Shift 收弓可取消射击。</p>
        <p><strong>刺客</strong>　准星变金时可顺劈前方 ${ASSASSIN_RANGE} 米内的对手。按住左键每 ${ASSASSIN_COOLDOWN.toFixed(2)} 秒出刀，不减速，松手即停。</p>
        <p><strong>破势与弹反</strong>　满蓄箭穿透护甲会击退对手、打断蓄力。刺客正对来箭，在中箭前点按左键可弹回一支箭，命中造成 1 点伤害。连砍不会重复弹反。</p>
        <p><strong>Q 闪步</strong>　沿移动方向冲出 ${stepLength.toFixed(1)} 米，原地按则后撤。冷却 ${stepCooldown} 秒，右下角金环亮起即可再用。闪步中可以拉弓，仍会受伤。</p>
        <p><strong>蹬墙续冲</strong>　闪步正撞墙前后约 ${(wallGrace * STEP).toFixed(2)} 秒，按沿墙方向和空格可续冲一次，总程不超过 ${stepLength.toFixed(1)} 米。W 不必松开，加按 A 或 D 和空格即可。</p>
        <p><strong>空格跳跃</strong>　跃起约 2.2 米，上半身可探出墙头，不能翻墙。</p>
        <p><strong>升级与重生</strong>　升级立即回满生命。弓箭手体型变大、移速略降，刺客体型不变、每级提速 ${speedStep} m/s。阵亡后 ${RESPAWN} 秒重生，经验重置为 10。重生保护持续 ${PROTECTION} 秒，攻击会提前解除。</p>
        </section>
        <section>
        <h3>能力球</h3>
        <div class="powers">${powerSummary()}</div>
        <p>小地图显示全场能力球，走进球体即可拾取。按日轮、鹿角和弯月寻找三座广场。</p>
        <p><strong>按住 M 放大全图</strong>　上方为北。青色箭头是你，金冠标出榜首，登顶后你的位置向所有人公开。亮红色是视线内的对手，暗红色是被遮挡或远处的对手。鼠标未锁定时，按住右键拖动转向。</p>
        <p><strong>满弓引晶</strong>　满蓄箭对准蓝水晶，一箭最多牵回三颗。石墙会切断牵引，对手也能中途截走。</p>
        <p><strong>鸣钟夺晶</strong>　用箭或刀击中旗帜下的铜盘，最多三枚水晶会飞向广场中央，谁都能抢。同一广场的铜盘共用 ${bellCooldown} 秒冷却。</p>
        <p><strong>鸣钟断箭</strong>　鸣钟后光幕从场心扩散，碰到的箭都会折断，包括自己的箭。可等光幕扫过再放箭，或跳起越过它射击。刀锋不受影响。</p>
        <p><strong>回看摄影</strong>　H 精简界面，P 定格最近 ${secondsOnFilm} 秒。拖动时间轴回看，空格播放，方向键逐帧，按 <kbd>[</kbd> 或 <kbd>]</kbd> 跳到上一个或下一个事件。按 R 从选中时刻重打，原局成绩不变。按 P 返回。</p>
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
      <div class="sound-line">游戏音效<button data-action="sound" aria-label="游戏音效"></button></div>
      <button class="action" data-action="resume" autofocus><span>继续游戏</span></button>
      <div class="menu-links">
        ${ready?'<button class="link" data-action="camera">回看摄影 <kbd>P</kbd></button>':''}
        <button class="link" data-action="codex">增益图鉴</button>
        <button class="link" data-action="exit">退出本局</button>
      </div>`,
    )
    this.refresh()
  }

  results(ranks: Actor[], history: MatchHistory) {
    const rank = ranks.findIndex((a) => a.id === 0) + 1
    this.modal(
      rank === 1 ? '夺得冠军' : `本局第 ${rank} 名`,
      `
      <div class="result-tabs" role="tablist" aria-label="结算视图">
        <button type="button" role="tab" id="tab-standings" aria-selected="true" data-tab="standings" aria-controls="result-standings">本局排名</button>
        <button type="button" role="tab" id="tab-recap" aria-selected="false" tabindex="-1" data-tab="recap" aria-controls="result-recap">战局回顾</button>
      </div>
      <div id="result-standings" class="result-view" role="tabpanel" aria-labelledby="tab-standings">
        <table aria-label="本局排名">
        <thead><tr><th>排名</th><th>选手</th><th>等级</th><th>击杀</th><th>阵亡</th><th>经验</th></tr></thead>
        <tbody>${ranks.map((a, i) => `<tr class="${a.id === 0 ? 'me' : ''}"><td aria-label="第 ${i + 1} 名">${i === 0 ? icon('crown') : i + 1}</td><td>${a.name}</td><td>Lv.${a.level}</td><td>${a.kills}</td><td>${a.deaths}</td><td>${a.xp} XP</td></tr>`).join('')}</tbody>
        </table>
      </div>
      ${recap(history, ranks)}
      <div class="result-actions"><button class="link" data-action="exit">返回首页</button>
      <button class="link" data-action="camera">${filmIcon}回看摄影</button>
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
