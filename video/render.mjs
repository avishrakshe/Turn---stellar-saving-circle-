// Renders index.html to a video, one exact frame at a time, and adds the music.
//
//   node render.mjs out.mp4              the whole video, 1080p at 60 fps
//   node render.mjs shots 1.5 8.2 44     only these moments, as PNGs in ./shots
//
// Needs Chrome, ffmpeg, Python with numpy, and `npm install` in this folder and in app/.
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import puppeteer from 'puppeteer-core'

const FPS = 60
const WORKERS = 6
const CHROME =
  process.env.CHROME_PATH ??
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome'].find(existsSync)
const [target = 'turn-demo.mp4', ...moments] = process.argv.slice(2)

// The page loads fonts from app/ and hashes from deployments/, so serve the repository.
const root = resolve(import.meta.dirname, '..')
const types = { '.html': 'text/html', '.json': 'application/json', '.webp': 'image/webp', '.woff2': 'font/woff2' }
const server = createServer((req, res) => {
  const file = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)))
  if (!file.startsWith(root + sep) || !types[extname(file)] || !existsSync(file)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': types[extname(file)] })
  createReadStream(file).pipe(res)
}).listen(0, '127.0.0.1')
await once(server, 'listening')

// One browser per page: a tab behind another one is paused by Chrome.
const browsers = []
async function open() {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--force-color-profile=srgb', '--hide-scrollbars'] })
  browsers.push(browser)
  const page = await browser.newPage()
  page.on('console', (m) => m.type() === 'error' && console.error(m.text()))
  page.on('pageerror', (e) => console.error(e.message))
  await page.setViewport({ width: 1920, height: 1080 })
  await page.goto(`http://127.0.0.1:${server.address().port}/video/index.html`)
  await page.waitForFunction('window.ready')
  return page
}

if (moments.length > 0) {
  mkdirSync(target, { recursive: true })
  const page = await open()
  for (const t of moments) {
    await page.evaluate((s) => window.render(s), Number(t))
    await page.screenshot({ path: join(target, `${t.padStart(5, '0')}.png`) })
  }
} else {
  const music = `${target}.wav`
  const python = spawnSync('python', [join(import.meta.dirname, 'music.py'), music], { stdio: 'inherit' })
  if (python.status !== 0) throw new Error('The music was not made. Is numpy installed?')
  const total = (await (await open()).evaluate('window.DURATION')) * FPS
  // Each worker draws one stretch of frames; ffmpeg joins them without re-encoding.
  const parts = await Promise.all(
    Array.from({ length: WORKERS }, async (_, w) => {
      const from = Math.round((total * w) / WORKERS)
      const to = Math.round((total * (w + 1)) / WORKERS)
      const part = `${target}.${w}.mp4`
      const page = await open()
      const encoder = spawn(
        'ffmpeg',
        `-v error -y -f image2pipe -c:v mjpeg -framerate ${FPS} -i - -vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p -c:v libx264 -preset slow -crf 20 -colorspace bt709 -color_primaries bt709 -color_trc bt709`
          .split(' ')
          .concat(part),
        { stdio: ['pipe', 'inherit', 'inherit'] },
      )
      for (let frame = from; frame < to; frame++) {
        await page.evaluate((s) => window.render(s), frame / FPS)
        const jpeg = await page.screenshot({ type: 'jpeg', quality: 96, optimizeForSpeed: true })
        if (!encoder.stdin.write(jpeg)) await once(encoder.stdin, 'drain')
        if ((frame - from) % 300 === 0) console.log(`part ${w + 1}: ${Math.round(((frame - from) / (to - from)) * 100)}%`)
      }
      encoder.stdin.end()
      const [code] = await once(encoder, 'close')
      if (code !== 0) throw new Error(`ffmpeg stopped with ${code}`)
      return part
    }),
  )
  const list = `${target}.txt`
  writeFileSync(list, parts.map((part) => `file '${resolve(part).replaceAll('\\', '/')}'\n`).join(''))
  const ffmpeg = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', music, '-map', '0:v', '-map', '1:a']
      .concat('-c:v copy -c:a aac -b:a 192k -movflags +faststart -shortest'.split(' '))
      .concat(target),
    { stdio: 'inherit' },
  )
  for (const file of [...parts, music, list]) rmSync(file, { force: true })
  if (ffmpeg.status !== 0) throw new Error('Joining the parts failed.')
}
await Promise.all(browsers.map((browser) => browser.close()))
server.close()
console.log('done:', target)
