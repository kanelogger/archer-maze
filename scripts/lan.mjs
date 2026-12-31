// The entire website is a single embedded file, including workers and media.
// No directory serving, dev server or outbound connections.
import { networkInterfaces } from 'node:os'
import page from '../output/ArcherMaze-LAN.html' with { type: 'file' }
import { STEP } from '../src/config/balance'
import { Room } from '../src/lan/Room'

const port = Number(process.argv.find(arg => arg.startsWith('--port='))?.slice(7) ?? 5189)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('端口范围为 1024–65535')
const local = 'http://127.0.0.1:' + port
// Local QA can exercise the room without exposing a network interface.
const localOnly = process.argv.includes('--local-only')
const interfaces = (localOnly ? [] : Object.entries(networkInterfaces()))
  .filter(([name]) => !/^(utun|tun|tap|awdl|llw|docker|veth|tailscale)/.test(name))
  .flatMap(([, list]) => list ?? [])
  .filter(entry => !entry.internal && entry.family === 'IPv4'
    && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(entry.address))
const urls = interfaces.map(({ address }) => 'http://' + address + ':' + port)
const allowed = new Set([local, 'http://localhost:' + port, ...urls])
function asNumber(address) {
  return address.split('.').reduce((n, octet) => (n << 8) | Number(octet), 0)
}

function onLan(address) {
  if (address === '127.0.0.1') return true
  return !!address && interfaces.some(net =>
    ((asNumber(net.address) ^ asNumber(address)) & asNumber(net.netmask)) === 0)
}

const room = new Room(() => crypto.getRandomValues(new Uint32Array(1))[0])
const server = Bun.serve({
  hostname: localOnly ? '127.0.0.1' : '0.0.0.0',
  port,
  fetch(request, server) {
    const url = new URL(request.url)
    const origin = request.headers.get('origin')
    const remote = server.requestIP(request)?.address.replace(/^::ffff:/, '')
    if (!onLan(remote) || !allowed.has(url.origin) || (origin && origin !== url.origin))
      return new Response('仅支持本机与同一局域网。', { status: 403 })
    if (request.method === 'GET') {
      if (url.pathname === '/')
        return new Response(Bun.file(page), { headers: {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        } })
      if (url.pathname === '/room.json') return Response.json({ urls, localOnly })
      if (url.pathname === '/play' && origin === url.origin && server.upgrade(request)) return
    }
    return new Response('Not found', { status: 404 })
  },
  websocket: {
    maxPayloadLength: 2048,
    backpressureLimit: 1024 * 1024,
    closeOnBackpressureLimit: true,
    idleTimeout: 30,
    sendPings: true,
    open(peer) { room.connect(peer) },
    message(peer, message) {
      if (typeof message === 'string') room.receive(peer, message)
      else peer.close(1003, '仅支持文本消息')
    },
    close(peer) { room.disconnect(peer) },
  },
})

// The room clock is independent of both browsers. Bound catch-up after sleep.
const stepMs = STEP * 1000
let previous = performance.now()
let elapsed = 0
setInterval(() => {
  const now = performance.now()
  elapsed += Math.min(250, now - previous)
  previous = now
  while (elapsed >= stepMs) {
    room.step()
    elapsed -= stepMs
  }
}, 8)

console.log('\n迷宫弓箭手 · 局域网对战（1–8 人）\n')
console.log('本机打开  ' + local)
for (const url of urls) console.log('邀请好友  ' + url)
if (localOnly) console.log('仅允许本机连接。')
else if (!urls.length) console.log('没有找到局域网地址。请连接同一 Wi-Fi 或有线网络后重启。')
console.log('\n对战时请保持此窗口开启。按 Ctrl+C 关闭房间。\n')
if (process.platform === 'darwin' && !process.argv.includes('--no-open'))
  Bun.spawn(['open', local])
