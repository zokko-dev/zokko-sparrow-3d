import './style.css'
import type { Quality } from '../sparrow/SparrowConfig.ts'
import { lang } from './i18n.ts'
import { Panel } from './Panel.ts'
import { SparrowViewer } from './SparrowViewer.ts'

document.documentElement.lang = lang
const q = new URLSearchParams(location.search),
  viewer = new SparrowViewer(document.querySelector<HTMLElement>('#app')!, {
    quality: (q.get('quality') as Quality | null) ?? 'high',
    seed: +(q.get('seed') ?? 20),
    autonomous: q.has('auto'),
  }),
  panel = new Panel(viewer)
if (q.has('clean')) panel.clean(true, false)
if (!q.has('still')) viewer.start()
Object.assign(globalThis, { viewer, ready: true })
performance.mark('ready')
if (import.meta.env.DEV)
  void Promise.all([import('./Export.ts'), import('../sparrow/SparrowExport.ts'), import('./Stage.ts')]).then(([a, b, c]) =>
    Object.assign(globalThis, { glb: { ...a, ...b, ...c } }),
  )
