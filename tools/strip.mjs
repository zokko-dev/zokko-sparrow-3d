// Turns a motion into a single image made of frames taken at set times.
// Usage: node tools/strip.mjs <scenario.js>  The scenario default-exports [{ out, setup, from, step, count, cols, w, h, view, dist, each }]
import { chromium } from 'playwright-core'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
const list = (await import(pathToFileURL(process.argv[2]).href)).default
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
})
const run = async (o) => {
  const page = await browser.newPage({ viewport: { width: o.w ?? 420, height: o.h ?? 320 }, deviceScaleFactor: o.dpr ?? 1 })
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`[${m.type()}]`, m.text().slice(0, 1500)))
  page.on('pageerror', (e) => console.log('[pageerror]', e.stack?.slice(0, 900)))
  await page.goto(`${process.env.URL ?? 'http://localhost:5231/'}?still&clean&quality=${o.quality ?? 'high'}`)
  await page.waitForFunction(() => globalThis.ready, null, { timeout: 25000 })
  const r = await page.evaluate(async (o) => {
    const v = viewer,
      s = v.sparrow
    const scene = v.renderer.domElement
    v.controller.enabled = false
    const go = (sec) => {
      for (let t = 0; t < sec - 1e-6; t += 1 / 120) v.advance(1 / 120, true)
    }
    Object.assign(globalThis, { go, v, s })
    const log = await (0, eval)(`(async () => { ${o.setup ?? ''} })()`)
    const cols = o.cols ?? 6,
      rows = Math.ceil(o.count / cols),
      W = scene.width,
      H = scene.height
    const sheet = document.createElement('canvas')
    sheet.width = W * cols
    sheet.height = H * rows
    const g = sheet.getContext('2d')
    const out = []
    go(o.from ?? 0)
    for (let i = 0; i < o.count; i++) {
      if (i) go(o.step)
      if (o.view) v.orbit.view(o.view)
      if (o.dist) v.orbit.wantDistance = o.dist
      v.orbit.jump()
      v.render()
      const x = (i % cols) * W,
        y = Math.floor(i / cols) * H
      g.drawImage(scene, x, y)
      g.drawImage(v.overlay.canvas, x, y, W, H)
      g.font = `${Math.round(H / 22)}px monospace`
      g.fillStyle = '#222'
      // Setting label to false leaves out the time text
      if (o.label !== false)
        g.fillText(
          `${((o.from ?? 0) + i * o.step).toFixed(3)}s ${s.loco.mode}${s.flight.active ? ' ' + s.flight.phase : ''}`,
          x + 6,
          y + H / 16,
        )
      if (o.each) out.push((0, eval)(o.each))
    }
    return { url: sheet.toDataURL('image/jpeg', 0.9), log, out }
  }, o)
  await writeFile(o.out, Buffer.from(r.url.split(',')[1], 'base64'))
  if (r.log !== undefined) console.log(o.out.split('/').pop(), JSON.stringify(r.log).slice(0, 1500))
  if (r.out.length)
    console.log(
      r.out
        .map((x) => JSON.stringify(x))
        .join('\n')
        .slice(0, 5000),
    )
  await page.close()
}
// Run three at a time so that not too many pages are open at once
for (let i = 0; i < list.length; i += 3) await Promise.all(list.slice(i, i + 3).map(run))
await browser.close()
