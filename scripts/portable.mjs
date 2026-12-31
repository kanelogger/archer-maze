// A second Vite output for opening the demo from disk. Keep dist/ immutable.
import { build } from 'vite'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const lan = process.argv.includes('--lan')
const bundle = await build({
  root,
  configFile: false,
  mode: 'portable',
  plugins: lan ? [{
    name: 'local-duel',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html
        .replace('/src/main.ts', '/src/lan/client.ts')
        .replace('<main id="home">', '<main id="home" hidden>')
        .replace('Archer Maze .io', '局域网对战'),
    },
  }] : [],
  build: {
    write: false,
    copyPublicDir: false,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
const entries = new Map(bundle.output.map((file) => ['/' + file.fileName, file]))
const inline = (type, content) => 'data:' + type + ';base64,' + Buffer.from(content).toString('base64')
const assets = {}
for (const folder of ['art', 'foley']) {
  for (const file of await readdir(resolve(root, 'public', folder))) {
    const path = '/' + folder + '/' + file
    if (!/\.(wav|webp)$/.test(file)) continue
    // Keep the historical slab source in public/art for comparisons.
    // The playable paving samples setts and setts-relief. The practice
    // stills are only read by the solo menu.
    if(path==='/art/paving.webp'||(lan&&path.startsWith('/art/drill-')))continue
    assets[path] = inline(
      file.endsWith('.wav') ? 'audio/wav' : 'image/webp',
      await readFile(resolve(root, 'public', folder, file)),
    )
  }
}
const image = async (name) =>
  inline(
    name.endsWith('.svg') ? 'image/svg+xml' : 'image/webp',
    await readFile(resolve(root, 'public', name)),
  )
const cover = assets['/art/cover.webp']
delete assets['/art/cover.webp']
const crystal = await image('crystal.svg')
assets['/crystal.svg'] = crystal
let html = entries.get('/index.html').source.toString()
const js = bundle.output.filter((file) => file.type === 'chunk')
if (js.length !== 1 || js[0].imports.length || js[0].dynamicImports.length)
  throw Error('Expected one self-contained module')
let code = js[0].code
for (const [url, file] of entries) {
  if (file.type === 'asset' && url.endsWith('.js')) {
    if (!code.includes(url)) throw Error('Unknown worker location: ' + url)
    code = code.replaceAll(url, inline('text/javascript', file.source))
  }
}
// Embed a single copy of the cover, including in the loading-screen CSS.
html = html
  .replace(/<link[^>]*rel="preload"[^>]*>/g, '')
  .replace(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, path) => {
    const css = entries
      .get(path)
      .source.toString()
      .replaceAll(/url\(["']?\/art\/cover\.webp["']?\)/g, 'var(--cover-image)')
    return '<style>:root{--cover-image:url(' + cover + ')}' + css + '</style>'
  })
  .replaceAll('/title.webp', await image('title.webp'))
  .replaceAll('/crystal.svg', crystal)
  .replace(/<script[^>]*src="[^"]+"><\/script>/g, '')
if (/(?:src|href)="\//.test(html) || html.includes('url(/art/')) throw Error('Unbundled HTML image')
code = code.replaceAll(/<\/script/gi, '<\\/script')
const module =
  '<script type="module">const bundledMedia=' + JSON.stringify(assets) + ';\n' + code + '\n</script>'
html = html.replace('</body>', () => module + '\n</body>')
await mkdir(resolve(root, 'output'), { recursive: true })
const filename = resolve(root, 'output', lan ? 'ArcherMaze-LAN.html' : 'ArcherMaze.html')
await writeFile(filename, html)
console.log(filename, Buffer.byteLength(html), 'bytes')
