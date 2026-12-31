// Measures the time per frame for each quality level and scene with the same camera and path, one at a time so they do not affect each other
import { chromium } from 'playwright-core'
import { writeFile } from 'node:fs/promises'
const [w, h, dpr, sec] = (process.argv[2] ?? '1440x900x2x2').split('x').map(Number)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
})
const rows = []
let env
for (const quality of (process.argv[3] ?? 'ultra,high,medium,low').split(',')) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr })
  page.on('pageerror', (e) => console.log('[pageerror]', e.message))
  await page.goto(`${process.env.URL ?? 'http://localhost:5231/'}?clean&quality=${quality}`)
  await page.waitForFunction(() => globalThis.ready, null, { timeout: 25000 })
  const r = await page.evaluate(
    async ([sec, quality]) => {
      const v = viewer,
        s = v.sparrow,
        sleep = (t) => new Promise((r) => setTimeout(r, t * 1000))
      const gl = v.renderer.getContext(),
        info = gl.getExtension('WEBGL_debug_renderer_info')
      const scenes = {
        idle: () => v.reset(),
        'hop series': () => {
          v.reset()
          s.play('HopSeries')
          v.loop = 'HopSeries'
        },
        'to perch': () => {
          v.reset()
          s.play('ShortFlight')
          v.loop = 'ShortFlight'
        },
        'close-up': () => {
          v.reset()
          v.orbit.look('shoulder')
          s.play('PreenWing')
          v.loop = 'PreenWing'
        },
      }
      const out = []
      await sleep(0.5)
      for (const [name, start] of Object.entries(scenes)) {
        v.orbit.look('body')
        v.orbit.view('start', true)
        start()
        v.orbit.jump()
        // Record the delay of the first draws separately instead of mixing it into the average
        v.clearStats()
        await sleep(0.3)
        const first = v.stats().max
        v.clearStats()
        await sleep(sec)
        out.push({ name, first, ...v.stats() })
      }
      return {
        out,
        env: {
          gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '',
          ua: navigator.userAgent,
          px: [gl.drawingBufferWidth, gl.drawingBufferHeight],
          heap: performance.memory?.usedJSHeapSize,
          load: Math.round(performance.getEntriesByName('ready')[0]?.startTime ?? 0),
          feathers: s.model.shape(quality).body.userData.feathers,
        },
      }
    },
    [sec, quality],
  )
  env = r.env
  for (const x of r.out) {
    rows.push({ quality, feathers: r.env.feathers, load: r.env.load, ...x })
    console.log(
      quality.padEnd(7),
      x.name.padEnd(10),
      `fps ${x.fps.toFixed(1)}  median ${x.median.toFixed(2)}  95% ${x.p95.toFixed(2)}  max ${x.max.toFixed(1)}  first ${x.first.toFixed(1)}  CPU ${x.cpuMedian.toFixed(2)}/${x.cpuP95.toFixed(2)}  GPU ${x.gpuMedian?.toFixed(2) ?? '-'}  calls ${x.calls}  tri ${x.triangles}  n=${x.frames}`,
    )
  }
  console.log(`        ${r.env.feathers} body feathers, ready in ${r.env.load} ms`)
  await page.close()
}
await browser.close()
console.log(JSON.stringify(env))
await writeFile(new URL('./out/bench.json', import.meta.url), JSON.stringify({ size: [w, h, dpr], env, rows }, null, 1)).catch(() => {})
