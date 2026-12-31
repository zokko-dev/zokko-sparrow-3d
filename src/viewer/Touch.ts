import { t } from './i18n.ts'
import type { SparrowController, Key } from './SparrowController.ts'
import type { SparrowViewer } from './SparrowViewer.ts'

/** Whether fingers are the main way to point. A laptop with a touch screen counts only once its screen has been touched. */
export const touching = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

/**
 * iOS takes a tap followed by a hold for text selection and shows its magnifier. Stopping the second touchstart prevents that.
 * Never stop every touchstart: then Safari sends no click, and only a click allows sound.
 */
export function noSelection(e: HTMLElement): void {
  let last = -Infinity
  e.addEventListener(
    'touchstart',
    (x) => {
      if (x.cancelable && x.timeStamp - last < 500) x.preventDefault()
      last = x.timeStamp
    },
    { passive: false },
  )
}
/**
 * Makes a button work while another finger is on the pad. Browsers send no click for a second finger, so a lifted finger counts,
 * and the click that may follow is ignored. Mouse, keyboard and screen readers still use click.
 */
export function tappable(b: HTMLButtonElement, f: () => void): HTMLButtonElement {
  let last = -Infinity
  b.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch' || !b.contains(document.elementFromPoint(e.clientX, e.clientY))) return
    last = performance.now()
    f()
  })
  b.onclick = () => {
    if (performance.now() - last > 700) f()
  }
  return b
}

/** How far the knob can move from the center, and the tilt at the edge of the ring (as a share of the ring's radius) */
const KNOB = 0.62,
  EDGE = 0.8

const BUTTONS: { key: Key; label: string; hint?: string }[] = [
  { key: 'chirp', label: 'Chirp' },
  { key: 'groom', label: 'Preen' },
  { key: 'peck', label: 'Peck' },
  { key: 'bathe', label: 'Bathe' },
  { key: 'land', label: 'Fly there' },
  { key: 'jump', label: 'Jump', hint: 'hold to fly' },
]

/** On-screen controls for fingers: a pad for moving at the bottom left, round buttons at the bottom right */
export class Touch {
  readonly stick = document.createElement('div')
  readonly pad = document.createElement('div')
  private readonly knob = document.createElement('i')
  private readonly buttons = new Map<Key, HTMLButtonElement>()
  private readonly down: HTMLButtonElement
  private flying = false
  /** Buttons with a finger on them */
  private readonly held = new Set<Key>()

  constructor(private readonly v: SparrowViewer) {
    this.stick.className = 'stick'
    this.stick.setAttribute('role', 'group')
    this.stick.setAttribute('aria-label', t('Move'))
    this.stick.append(this.knob)
    this.pad.className = 'pad'
    for (const b of BUTTONS) {
      const e = this.button(b.key, b.label, b.hint)
      this.buttons.set(b.key, e)
      this.pad.append(e)
    }
    // Takes the place of Peck in the air
    this.down = this.button('slow', 'Down')
    this.down.hidden = true
    this.buttons.get('peck')!.after(this.down)
    for (const e of [this.stick, this.pad]) {
      e.dataset.panel = ''
      e.oncontextmenu = (x) => x.preventDefault()
      noSelection(e)
    }
    this.follow()
    v.controller.onClear = () => this.show(0, 0)
  }

  private button(key: Key, label: string, hint?: string): HTMLButtonElement {
    const b = document.createElement('button'),
      c: SparrowController = this.v.controller
    b.type = 'button'
    b.className = key
    b.textContent = t(label)
    if (hint) {
      const small = document.createElement('small')
      small.textContent = t(hint)
      b.append(small)
    }
    b.onpointerdown = (e) => {
      b.setPointerCapture(e.pointerId)
      this.held.add(key)
      c.press(key)
    }
    b.onpointerup = b.onpointercancel = () => {
      this.v.voice.unlock()
      this.held.delete(key)
      c.release(key)
    }
    // Screen readers send a click with no pointer events
    b.onclick = (e) => {
      if (e.detail) return
      c.press(key)
      c.release(key)
    }
    return b
  }

  /** Follows the finger that started on the ring, even outside it */
  private follow(): void {
    const { stick } = this,
      move = (e: PointerEvent) => {
        if (!stick.hasPointerCapture(e.pointerId)) return
        const r = stick.getBoundingClientRect(),
          half = (r.width / 2) * EDGE
        this.put((e.clientX - r.left - r.width / 2) / half, (e.clientY - r.top - r.height / 2) / half)
      },
      end = () => this.put(0, 0)
    stick.onpointerdown = (e) => {
      stick.setPointerCapture(e.pointerId)
      move(e)
    }
    stick.onpointermove = move
    stick.onpointerup = () => {
      this.v.voice.unlock()
      end()
    }
    stick.onpointercancel = end
  }
  private put(x: number, y: number): void {
    this.v.controller.stick.set(x, y)
    this.show(x, y)
  }
  private show(x: number, y: number): void {
    const tilt = Math.hypot(x, y),
      k = (KNOB * 50) / Math.max(1, tilt)
    this.knob.style.transform = `translate(${(x * k).toFixed(1)}px, ${(y * k).toFixed(1)}px)`
    this.stick.toggleAttribute('data-fast', this.v.controller.pace(tilt) === 'fast')
  }

  /** Called every frame. Swaps the buttons in the air and points out the one that uses the current selection. */
  update(): void {
    const { sparrow, selection } = this.v,
      fly = sparrow.loco.mode === 'flight'
    if (fly !== this.flying) {
      this.flying = fly
      this.down.hidden = !fly
      this.buttons.get('peck')!.hidden = fly
      // A button that disappears under a finger never sees it lift
      const gone = fly ? 'peck' : 'slow'
      if (this.held.delete(gone)) this.v.controller.release(gone)
      const jump = this.buttons.get('jump')!
      jump.firstChild!.textContent = t(fly ? 'Up' : 'Jump')
      jump.querySelector('small')!.hidden = fly
      this.buttons.get('land')!.textContent = t(fly ? 'Land' : 'Fly there')
    }
    this.buttons.get('peck')!.toggleAttribute('data-next', selection.seed?.state === 'ground')
    this.buttons.get('land')!.toggleAttribute('data-next', !!(selection.perch ?? selection.point))
  }
}
