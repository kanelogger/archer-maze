import { MATCH_TIME } from '../config/balance'
import { rng } from '../core/math'
import { compareRank } from '../core/progression'
import type { Actor, Role } from '../core/types'
import { media } from '../media'
import { icon } from '../ui/icons'
import { NAME_PATTERN, type ClientMessage, type ServerMessage } from './protocol'
import './lobby.css'

interface Actions {
  send: (msg: ClientMessage) => void
  resume: () => void
  leave: () => void
  mute: () => boolean
}

const roleName = { archer: '弓箭手', assassin: '刺客' }
const roleCard = (role: Role, detail: string) => `
  <button type="button" class="role-card role-${role}" data-role="${role}" aria-pressed="false" disabled>
    <span class="role-art"></span>
    <span class="lan-role">${icon(role === 'archer' ? 'arrow' : 'dagger')}
      <strong>${roleName[role]}</strong><small>${detail}</small>
    </span>
  </button>`

export class Lobby {
  private home = document.querySelector<HTMLElement>('#home')!
  private panel = document.querySelector<HTMLDialogElement>('#panel')!
  private counter = document.createElement('div')
  private form = document.createElement('form')
  private name: HTMLInputElement
  private address: HTMLInputElement
  private ready: HTMLButtonElement
  private status: HTMLElement
  private role: Role = 'archer'
  private muted = false

  constructor(private actions: Actions) {
    document.title = '局域网对决 · 迷宫弓箭手'
    this.home.classList.add('lan-home')
    this.home.querySelector('footer div:last-child')!.innerHTML = '<kbd>ESC</kbd>菜单'
    const random = rng(94)
    this.home.querySelector('.atmosphere')!.innerHTML = Array.from({ length: 28 }, () =>
      `<i style="left:${random()*100}%;top:${random()*100}%;animation-delay:-${random()*10}s"></i>`,
    ).join('')
    this.form.className = 'lan-room'
    this.form.style.setProperty('--portraits', `url("${new URL(media('/art/roles.webp'), document.baseURI).href}")`)
    this.form.innerHTML = `
      <header><div><h2>局域网对决</h2>
        <p>1 对 1 · ${MATCH_TIME / 60} 分钟 · 经验最高者获胜</p>
      </div></header>
      <div class="lan-invite">
        <label for="lan-address">邀请链接</label>
        <input id="lan-address" readonly placeholder="正在获取地址…">
        <button type="button" id="lan-switch" hidden>切换</button>
        <button type="button" id="lan-copy" disabled>复制</button>
      </div>
      <div class="lan-seats">
        <div><label for="lan-name">你的昵称 <small id="lan-self"></small></label>
          <input id="lan-name" maxlength="10" autocomplete="off" spellcheck="false" disabled>
        </div>
        <i>VS</i>
        <div><div class="lan-label">对手 <small id="lan-peer-state"></small></div>
          <div id="lan-peer">等待加入</div>
        </div>
      </div>
      <div class="lan-roles" role="group" aria-label="你的职业">
        ${roleCard('archer', '远程蓄力')}${roleCard('assassin', '双刃近战')}
      </div>
      <button id="lan-ready" class="action" aria-pressed="false" disabled><span>准备对战</span></button>
      <p id="lan-status" role="status">正在连接房间…</p>`
    this.form.querySelector('header')!.prepend(this.home.querySelector('h1')!)
    this.home.querySelector('.menu')!.replaceWith(this.form)
    this.name = this.form.querySelector('#lan-name')!
    this.address = this.form.querySelector('#lan-address')!
    this.ready = this.form.querySelector('#lan-ready')!
    this.status = this.form.querySelector('#lan-status')!
    this.name.onfocus = () => this.name.select()
    this.name.oninput = () => this.name.setCustomValidity('')
    this.address.onclick = () => this.address.select()
    this.form.querySelector<HTMLButtonElement>('#lan-copy')!.onclick = () => void this.copyInvite()
    for (const btn of this.form.querySelectorAll<HTMLButtonElement>('[data-role]')) {
      btn.onclick = () => this.selectRole(btn.dataset.role as Role)
    }
    this.form.onsubmit = (event) => {
      event.preventDefault()
      if (this.ready.disabled) return
      if (this.ready.ariaPressed === 'true') return actions.send({ type: 'unready' })
      const name = this.name.value.trim() || this.name.defaultValue
      if (!NAME_PATTERN.test(name)) {
        this.name.setCustomValidity('昵称限 1–10 个汉字、英文字母、数字、下划线或短横线')
        this.name.reportValidity()
        return
      }
      this.name.value = name
      actions.send({ type: 'ready', name, role: this.role })
    }
    this.counter.id = 'lan-countdown'
    this.counter.hidden = true
    this.counter.setAttribute('role', 'status')
    document.querySelector('#loading')!.before(this.counter)
    this.panel.classList.add('lan-dialog')
    this.panel.setAttribute('aria-labelledby', 'lan-heading')
    this.panel.oncancel = (event) => {
      event.preventDefault()
      if (this.panel.querySelector('[data-action="resume"]')) actions.resume()
    }
    this.panel.onclick = (event) => {
      switch ((event.target as Element).closest('button')?.dataset.action) {
        case 'resume': actions.resume(); break
        case 'sound': this.toggleMute(); break
        case 'exit': actions.leave(); break
        case 'rematch': actions.send({ type: 'rematch' }); break
        case 'retry': location.reload(); break
      }
    }
    this.home.querySelector<HTMLButtonElement>('[data-action="sound"]')!.onclick = () => this.toggleMute()
    const full = this.home.querySelector<HTMLButtonElement>('[data-action="fullscreen"]')!
    full.hidden = !document.fullscreenEnabled
    full.onclick = () => {
      const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
      change.catch(() => { full.title = '无法进入全屏' })
    }
    document.addEventListener('fullscreenchange', () => this.tools())
    this.tools()
    this.selectRole('archer')
    this.home.hidden = false
  }

  private tools() {
    const full = this.home.querySelector<HTMLButtonElement>('[data-action="fullscreen"]')!
    full.innerHTML = icon(document.fullscreenElement ? 'shrink' : 'fullscreen')
    full.ariaLabel = full.title = document.fullscreenElement ? '退出全屏' : '全屏'
    const sound = this.home.querySelector<HTMLButtonElement>('[data-action="sound"]')!
    sound.innerHTML = icon(this.muted ? 'muted' : 'sound')
    sound.ariaLabel = sound.title = this.muted ? '开启音效' : '关闭音效'
    const toggle = this.panel.querySelector<HTMLButtonElement>('[data-action="sound"]')
    if (toggle) toggle.innerHTML = sound.innerHTML + sound.title
  }

  private toggleMute() {
    this.muted = this.actions.mute()
    this.tools()
  }

  private selectRole(role: Role) {
    this.role = role
    for (const button of this.form.querySelectorAll<HTMLButtonElement>('[data-role]')) {
      button.ariaPressed = String(button.dataset.role === role)
    }
  }

  setAddresses(urls: string[]) {
    let index = 0
    this.address.value = urls[0] ?? ''
    this.address.placeholder = '未找到局域网地址'
    this.form.querySelector<HTMLButtonElement>('#lan-copy')!.disabled = !urls.length
    const cycle = this.form.querySelector<HTMLButtonElement>('#lan-switch')!
    cycle.hidden = urls.length < 2
    cycle.onclick = () => {
      index = (index + 1) % urls.length
      this.address.value = urls[index]
    }
  }

  private async copyInvite() {
    const button = this.form.querySelector<HTMLButtonElement>('#lan-copy')!
    try {
      await navigator.clipboard.writeText(this.address.value)
    } catch {
      // LAN HTTP may not expose the Clipboard API. Keep the URL selected for manual copying.
      this.address.select()
      if (!document.execCommand?.('copy')) {
        this.status.textContent = '链接已选中，按 Ctrl+C 或 ⌘C 复制'
        return
      }
    }
    button.textContent = '已复制'
    setTimeout(() => { button.textContent = '复制' }, 1800)
  }

  lobby({ seat, players, notice }: Extract<ServerMessage, { type: 'lobby' }>) {
    this.counter.hidden = true
    this.panel.close()
    this.home.hidden = false
    const self = players[seat]!
    const peer = players[1 - seat]
    if (!this.name.defaultValue) this.name.defaultValue = self.name
    if (self.ready) {
      this.name.value = self.name
      this.selectRole(self.role)
    }
    this.name.disabled = self.ready
    this.ready.disabled = false
    this.ready.ariaPressed = String(self.ready)
    this.ready.querySelector('span')!.textContent = self.ready ? '取消准备' : '准备对战'
    for (const button of this.form.querySelectorAll<HTMLButtonElement>('[data-role]')) {
      button.disabled = self.ready
    }
    this.form.querySelector('#lan-self')!.textContent = self.ready ? '已准备' : ''
    this.form.querySelector('#lan-peer')!.textContent = peer?.name ?? '等待加入…'
    this.form.querySelector('#lan-peer-state')!.textContent = peer?.ready
      ? roleName[peer.role] + ' · 已准备'
      : peer ? '选择中' : ''
    this.notice(notice ?? (
      !peer ? '请好友在同一局域网内打开邀请链接'
        : self.ready ? '已准备，等待对手准备'
        : peer.ready ? '对手已准备，点击准备即可开战' : '双方准备后自动开战'
    ))
  }

  notice(message: string) {
    this.status.textContent = message
  }

  loading() {
    this.playing()
    this.counter.textContent = '等待对手载入迷宫…'
    this.counter.classList.add('lan-waiting')
    this.counter.hidden = false
  }

  countdown(seconds: number) {
    this.counter.classList.remove('lan-waiting')
    this.counter.textContent = String(seconds)
    this.counter.hidden = seconds <= 0
  }

  playing() {
    this.home.hidden = true
    this.counter.hidden = true
    this.panel.close()
  }

  private dialog(title: string, content: string) {
    this.playing()
    this.panel.innerHTML = `<h2 id="lan-heading"></h2>${content}`
    this.panel.querySelector('h2')!.textContent = title
    this.panel.showModal()
  }

  pause() {
    this.dialog('对战菜单', `
      <p>对局仍在继续，退出将结束本局。</p>
      <button class="action" data-action="resume"><span>继续游戏</span></button>
      <div class="menu-links">
        <button class="link" data-action="sound"></button>
        <button class="link" data-action="exit">退出对局</button>
      </div>`)
    this.tools()
  }

  results(ranks: Actor[], seat: number) {
    const draw = compareRank(ranks[0], ranks[1]) === 0
    this.dialog(draw ? '平局' : ranks[0].id === seat ? '赢得对决' : '惜败', `
      <table><thead><tr><th>排名</th><th>选手</th><th>职业</th><th>经验</th><th>击杀</th><th>阵亡</th></tr></thead><tbody></tbody></table>
      <button class="action" data-action="rematch"><span>再来一局</span></button>
      <button class="link" data-action="exit">退出房间</button>`)
    const table = this.panel.querySelector('tbody')!
    ranks.forEach((a, i) => {
      const row = table.insertRow()
      row.classList.toggle('me', a.id === seat)
      for (const cell of [draw ? '并列' : i + 1, a.name, roleName[a.role], a.xp, a.kills, a.deaths]) {
        row.insertCell().textContent = String(cell)
      }
    })
  }

  error(message: string, title = '无法加入对局') {
    this.dialog(title, `
      <p></p><button class="action" data-action="retry"><span>重新连接</span></button>`)
    this.panel.querySelector('p')!.textContent = message
  }
}
