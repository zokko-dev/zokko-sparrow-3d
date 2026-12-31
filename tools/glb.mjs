// Exports the bird with every action to release/sparrow.glb, plus two coarser levels of detail for tools/release.sh.
// Reads each file back, compares it with the source and prints the result
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
const out = new URL('../release/', import.meta.url),
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
  })
await mkdir(new URL('lod/', out), { recursive: true })
const run = async (file, options) => {
  const page = await browser.newPage({ viewport: { width: 600, height: 400 } })
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`[${m.type()}]`, m.text().slice(0, 800)))
  page.on('pageerror', (e) => console.log('[pageerror]', e.stack?.slice(0, 900)))
  await page.goto(`${process.env.URL ?? 'http://localhost:5231/'}?still&clean`)
  await page.waitForFunction(() => globalThis.glb, null, { timeout: 25000 })
  const saved = page.waitForEvent('download', { timeout: 300000 })
  const report = await page.evaluate(async (options) => {
    const r = await glb.exportSparrow(viewer.renderer, new glb.Stage(), viewer.sparrow.model.plumage, options),
      report = await glb.verifyGLB(r),
      a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([r.data]))
    a.download = 'sparrow.glb'
    a.click()
    return report
  }, options)
  await (await saved).saveAs(new URL(file, out).pathname)
  await page.close()
  return report
}
const [bird, ...lods] = await Promise.all([
  run('sparrow.glb', { clips: 'all' }),
  run('lod/sparrow_1.glb', { quality: 'medium', clips: 'none' }),
  run('lod/sparrow_2.glb', { quality: 'low', clips: 'none' }),
])
await browser.close()
const { error, clips, ...rest } = bird,
  worst = Math.max(...Object.values(error))
console.log(JSON.stringify(rest), `\n${clips.length} clips, largest bone error ${worst.toFixed(4)} mm`)
for (const l of lods) console.log(`level of detail: ${l.triangles} triangles, ${l.bones} bones`)
await writeFile(new URL('clips.json', out), JSON.stringify(clips))
if (worst > 0.05 || clips.length < 49) throw new Error('The export does not match the source')
