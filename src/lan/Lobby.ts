import { MATCH_TIME } from '../config/balance'
import { rng } from '../core/math'
import { compareRank } from '../core/progression'
import type { Actor, Role } from '../core/types'
import { media } from '../media'
import { icon } from '../ui/icons'
import { MAX_PLAYERS, NAME_PATTERN, type ClientMessage, type Player, type ServerMessage } from './protocol'
import './lobby.css'

interface Actions {
  send: (msg: ClientMessage) => void
  resume: () => void
  review: () => void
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
  private roster: HTMLElement
  private bans: HTMLElement
  private count: HTMLElement
  private players: (Player | null)[] = Array.from({ length: MAX_PLAYERS }, () => null)
  private seat = 0
  private banned: Role | null = null
  private role: Role = 'archer'
  private muted = false

  constructor(private actions: Actions) {
    document.title = '局域网对决 · 迷宫弓箭手'
    this.home.classList.add('lan-home')
    this.home.querySelector('footer div:last-child')!.innerHTML = '<kbd>ESC</kbd>菜单'
    for(const key of this.home.querySelectorAll('footer kbd')) {
      if(key.textContent==='P')key.parentElement!.innerHTML='<kbd>P</kbd>结算后回看'
    }
    const random = rng(94)
    this.home.querySelector('.atmosphere')!.innerHTML = Array.from({ length: 28 }, () =>
      `<i style="left:${random()*100}%;top:${random()*100}%;animation-delay:-${random()*10}s"></i>`,
    ).join('')
    this.form.className = 'lan-room'
    this.form.style.setProperty('--portraits', `url("${new URL(media('/art/roles.webp'), document.baseURI).href}")`)
    this.form.innerHTML = `
      <header><div><h2>局域网对决</h2>
        <p>${MAX_PLAYERS} 人混战 · 至少 1 人即可开局 · ${MATCH_TIME / 60} 分钟 · 经验最高者获胜</p>
      </div></header>
      <div class="lan-invite">
        <label for="lan-address">邀请链接</label>
        <input id="lan-address" readonly placeholder="正在获取地址…">
        <button type="button" id="lan-switch" hidden>切换</button>
        <button type="button" id="lan-copy" disabled>复制</button>
      </div>
      <div class="lan-name-row">
        <label for="lan-name">你的昵称</label>
        <input id="lan-name" maxlength="10" autocomplete="off" spellcheck="false" disabled>
        <small id="lan-count"></small>
      </div>
      <div class="lan-roster" id="lan-roster" role="list" aria-label="房间成员"></div>
      <div class="lan-bans" id="lan-bans" hidden>
        <span>房主禁用职业</span>
        <button type="button" class="lan-ban" data-ban="archer" aria-pressed="false">弓箭手</button>
        <button type="button" class="lan-ban" data-ban="assassin" aria-pressed="false">刺客</button>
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
    this.roster = this.form.querySelector('#lan-roster')!
    this.bans = this.form.querySelector('#lan-bans')!
    this.count = this.form.querySelector('#lan-count')!
    this.name.onfocus = () => this.name.select()
    this.name.oninput = () => this.name.setCustomValidity('')
    this.address.onclick = () => this.address.select()
    this.form.querySelector<HTMLButtonElement>('#lan-copy')!.onclick = () => void this.copyInvite()
    for (const btn of this.form.querySelectorAll<HTMLButtonElement>('[data-role]')) {
      btn.onclick = () => {
        if (!btn.disabled) this.selectRole(btn.dataset.role as Role)
      }
    }
    this.bans.onclick = (event) => {
      const btn = (event.target as Element).closest<HTMLButtonElement>('[data-ban]')
      if (!btn || !this.isHost()) return
      const role = btn.dataset.ban as Role
      this.actions.send({ type: 'ban', role: this.banned === role ? null : role })
    }
    this.roster.onchange = (event) => {
      const select = (event.target as Element).closest<HTMLSelectElement>('select[data-assign]')
      if (!select || !this.isHost()) return
      const role = select.value ? select.value as Role : null
      this.actions.send({ type: 'assign', seat: Number(select.dataset.assign), role })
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
    this.selectRole(this.role)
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
        case 'review': actions.review(); break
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
    this.home.hidden = false
  }

  private self() {
    return this.players[this.seat]
  }

  private isHost() {
    return this.self()?.host === true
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

  setAddresses(urls: string[], localOnly=false) {
    let index = 0
    if(localOnly){
      this.address.placeholder='仅本机可加入'
      this.address.closest<HTMLElement>('.lan-invite')!.hidden=true
      return
    }
    this.address.value = urls[0] ?? ''
    this.address.placeholder = urls.length ? '' : '未找到局域网地址'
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

  private renderRoster() {
    const host = this.isHost()
    const fragment = document.createDocumentFragment()
    this.players.forEach((player, seat) => {
      const row = document.createElement('div')
      row.className = 'lan-slot'
      row.setAttribute('role', 'listitem')
      row.classList.toggle('self', seat === this.seat)
      row.classList.toggle('host', player?.host === true)
      row.classList.toggle('empty', !player)
      row.classList.toggle('ready', player?.ready === true)
      const number = document.createElement('span')
      number.className = 'lan-seat-no'
      number.textContent = String(seat + 1)
      row.append(number)
      if (!player) {
        const name = document.createElement('span')
        name.className = 'lan-slot-name'
        name.textContent = '空闲席位 · 等待加入'
        row.append(name)
      } else {
        const name = document.createElement('span')
        name.className = 'lan-slot-name'
        name.textContent = player.name
        if (seat === this.seat) {
          const you = document.createElement('em')
          you.textContent = '你'
          name.append(you)
        }
        if (player.host) {
          const badge = document.createElement('em')
          badge.className = 'host'
          badge.textContent = '房主'
          name.append(badge)
        }
        const state = document.createElement('span')
        state.className = 'lan-slot-state'
        state.textContent = `${roleName[player.role]} · ${player.ready ? '已准备' : player.locked ? '房主分配' : '选择中'}`
        row.append(name, state)
        if (host) {
          const select = document.createElement('select')
          select.className = 'lan-assign'
          select.dataset.assign = String(seat)
          select.ariaLabel = `分配 ${player.name} 的职业`
          for (const [value, label] of [['', '自选'], ['archer', roleName.archer], ['assassin', roleName.assassin]] as const) {
            const option = document.createElement('option')
            option.value = value
            option.textContent = label
            option.disabled = value !== '' && value === this.banned
            select.append(option)
          }
          select.value = player.locked ? player.role : ''
          row.append(select)
        }
      }
      fragment.append(row)
    })
    this.roster.replaceChildren(fragment)
    const joined = this.players.filter((player): player is Player => player !== null)
    const ready = joined.filter(player => player.ready).length
    this.count.textContent = `已加入 ${joined.length}/${MAX_PLAYERS} · 已准备 ${ready}/${joined.length}`
    this.bans.hidden = !host
    this.bans.setAttribute('aria-label', `房主禁用职业，当前${this.banned ? '禁用' + roleName[this.banned] : '未禁用'}`)
    for (const button of this.bans.querySelectorAll<HTMLButtonElement>('[data-ban]')) {
      button.ariaPressed = String(button.dataset.ban === this.banned)
      button.disabled = !host
      button.title = button.ariaPressed === 'true' ? '点击解除禁用' : '点击禁用该职业'
    }
  }

  private nameOf(seat: number) {
    return this.players[seat]?.name ?? `席位 ${seat + 1}`
  }

  lobby({ seat, players, banned, notice }: Extract<ServerMessage, { type: 'lobby' }>) {
    this.counter.hidden = true
    this.panel.close()
    this.home.hidden = false
    this.seat = seat
    this.players = players
    this.banned = banned
    const self = players[seat]!
    if (!this.name.defaultValue) this.name.defaultValue = self.name
    if (self.ready || self.locked) {
      this.name.value = self.name
      this.selectRole(self.role)
    } else if (banned && this.role === banned) {
      // A newly banned role overrides the pending pick; only the other remains legal.
      this.selectRole(banned === 'archer' ? 'assassin' : 'archer')
    }
    this.name.disabled = self.ready
    this.ready.disabled = false
    this.ready.ariaPressed = String(self.ready)
    this.ready.querySelector('span')!.textContent = self.ready ? '取消准备' : '准备对战'
    for (const button of this.form.querySelectorAll<HTMLButtonElement>('[data-role]')) {
      button.disabled = self.ready || self.locked || button.dataset.role === banned
      button.title = button.dataset.role === banned ? '房主已禁用该职业' : self.locked ? '职业已由房主分配' : ''
    }
    this.renderRoster()
    const joined = players.filter((player): player is Player => player !== null)
    const others = joined.filter(player => !player.ready && player !== self)
    this.notice(notice ?? (
      !self.ready
        ? self.host
          ? `你是房主 · 至少 1 人即可开局，空缺席位由电脑补足${banned ? ` · 已禁用${roleName[banned]}` : ''}`
          : '选择职业后点击准备，等待房主开始'
        : others.length
          ? `等待 ${others.map(player => player.name).join('、')} 准备`
          : '已准备，等待开局'
    ))
  }

  notice(message: string) {
    this.status.textContent = message
  }

  loading(loaded: number[]) {
    this.playing()
    const joined = this.players.map((player, seat) => player && seat).filter((seat): seat is number => seat !== null)
    const done = joined.filter(seat => loaded.includes(seat)).map(seat => this.nameOf(seat))
    const pending = joined.filter(seat => !loaded.includes(seat)).map(seat => this.nameOf(seat))
    this.counter.classList.add('lan-waiting')
    this.counter.textContent = [
      done.length ? `已进入迷宫：${done.join('、')}` : '正在载入迷宫…',
      pending.length ? `等待载入：${pending.join('、')}` : '全员载入完成，准备开战',
    ].join('\n')
    this.counter.hidden = false
  }

  rematch(waiting: number[]) {
    const line = this.panel.querySelector('#lan-rematch-state')
    if (!line) return
    const waitingNames = waiting.map(seat => this.nameOf(seat))
    const remaining = this.players.map((player, seat) => player && seat)
      .filter((seat): seat is number => seat !== null && !waiting.includes(seat))
      .map(seat => this.nameOf(seat))
    line.textContent = waitingNames.length
      ? `已回到房间等待：${waitingNames.join('、')}${remaining.length ? `；仍在结算页：${remaining.join('、')}` : ''}`
      : `点击「再来一局」回到房间，所有玩家返回后可以重新准备`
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
      <p>对局仍在继续。退出后，电脑将接手你的位置。</p>
      <button class="action" data-action="resume"><span>继续游戏</span></button>
      <div class="menu-links">
        <button class="link" data-action="sound"></button>
        <button class="link" data-action="exit">退出对局</button>
      </div>`)
    this.tools()
  }

  results(ranks: Actor[], seat: number) {
    const draw = compareRank(ranks[0], ranks[1]) === 0
    const myRank = ranks.findIndex(a => a.id === seat)
    const title = draw ? '平局' : ranks[0].id === seat ? '赢得对决' : myRank < 0 ? '对局结束' : `第 ${myRank + 1} 名`
    this.dialog(title, `
      <p id="lan-rematch-state"></p>
      <table><thead><tr><th>排名</th><th>选手</th><th>职业</th><th>经验</th><th>击杀</th><th>阵亡</th></tr></thead><tbody></tbody></table>
      <button class="action" data-action="rematch"><span>再来一局</span></button>
      <div class="menu-links">
        <button class="link" data-action="review">回看摄影 <kbd>P</kbd></button>
        <button class="link" data-action="exit">退出房间</button>
      </div>`)
    const table = this.panel.querySelector('tbody')!
    ranks.forEach((a, i) => {
      const row = table.insertRow()
      row.classList.toggle('me', a.id === seat)
      const rank = draw || (i > 0 && compareRank(ranks[i - 1], a) === 0) ? '并列' : i + 1
      for (const cell of [rank, a.name, roleName[a.role], a.xp, a.kills, a.deaths]) {
        row.insertCell().textContent = String(cell)
      }
    })
    this.rematch([])
  }

  error(message: string, title = '无法加入对局') {
    this.dialog(title, `
      <p></p><button class="action" data-action="retry"><span>重新连接</span></button>`)
    this.panel.querySelector('p')!.textContent = message
  }
}
