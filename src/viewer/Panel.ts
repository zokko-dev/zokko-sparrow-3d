import { ACTIONS, type ActionName } from '../sparrow/SparrowActions.ts'
import type { StateName } from '../sparrow/SparrowAnimation.ts'
import { PLUMAGE, type Plumage, type PlumageName, type Quality } from '../sparrow/SparrowConfig.ts'
import type { Channel } from '../sparrow/SparrowPose.ts'
import { FOCUS, VIEWS, type Focus, type View } from './Orbit.ts'
import { DEBUG, type DebugKey } from './Overlay.ts'
import { LAYERS, type Layer, type SparrowViewer } from './SparrowViewer.ts'
import { lang, LANGS, setLang, t, type Lang } from './i18n.ts'
import { PROPS, type Prop } from './Stage.ts'
import { tappable, Touch, touching } from './Touch.ts'

type Child = Node | string
const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag),
    { class: c, ...rest } = props
  if (c) e.className = c
  Object.assign(e, rest)
  e.append(...children)
  return e
}
const keys = (kind: string, rows: [string, string][]) =>
  el(
    'table',
    { class: kind },
    ...rows.map(([k, text]) => el('tr', {}, el('th', { textContent: t(k) }), el('td', { textContent: t(text) }))),
  )
const button = (label: string, f: () => void, title = '') =>
  el('button', { type: 'button', textContent: t(label), title: t(title), onclick: f })
const section = (name: string, open: boolean, ...children: Child[]) =>
  el('details', { open }, el('summary', { textContent: t(name) }), el('div', { class: 'body' }, ...children))
const row = (...c: Child[]) => el('div', { class: 'row' }, ...c)
function slider(
  label: string,
  min: number,
  max: number,
  value: number,
  f: (v: number) => void,
  o: { step?: number; show?: (v: number) => string; onEnd?: (v: number) => void } = {},
) {
  const show = o.show ?? ((v: number) => v.toFixed(2)),
    out = el('output', { textContent: show(value) }),
    input = el('input', { type: 'range', min: `${min}`, max: `${max}`, step: `${o.step ?? 0.01}`, value: `${value}` })
  input.oninput = () => {
    out.textContent = show(+input.value)
    f(+input.value)
  }
  if (o.onEnd) input.onchange = () => o.onEnd!(+input.value)
  const root = el('label', { class: 'slider' }, el('span', { textContent: t(label) }), input, out)
  return Object.assign(root, {
    set(v: number) {
      input.value = `${v}`
      out.textContent = show(v)
    },
  })
}
const check = (label: string, value: boolean, f: (v: boolean) => void) => {
  const input = el('input', { type: 'checkbox', checked: value })
  input.onchange = () => f(input.checked)
  return Object.assign(el('label', { class: 'check' }, input, t(label)), { input })
}
const choose = <T extends string>(label: string, items: Record<T, string>, value: T, f: (v: T) => void) => {
  const s = el(
    'select',
    { onchange: () => f(s.value as T) },
    ...(Object.entries(items) as [T, string][]).map(([v, name]) => el('option', { value: v, textContent: t(name), selected: v === value })),
  )
  return Object.assign(el('label', { class: 'select' }, el('span', { textContent: t(label) }), s), { input: s })
}

const LINKS = { github: 'https://github.com/zokko-dev/zokko-sparrow-3d', kofi: 'https://ko-fi.com/zokko' }
/** The strip along the bottom: links out of the page, and the language */
function links(): HTMLElement {
  const link = (href: string, text: string) => el('a', { href, target: '_blank', rel: 'noopener', textContent: text }),
    pick = el(
      'select',
      { ariaLabel: t('Language'), onchange: () => setLang(pick.value as Lang) },
      ...Object.entries(LANGS).map(([value, name]) => el('option', { value, lang: value, textContent: name, selected: value === lang })),
    )
  return el('footer', { class: 'links' }, link(LINKS.github, 'GitHub'), link(LINKS.kofi, t('Support on Ko-fi')), pick)
}

const PLUMAGE_LABEL: Record<PlumageName, string> = {
  adultSpring: 'Adult, spring',
  adultFresh: 'Adult, fresh plumage',
  adultWorn: 'Adult, worn plumage',
  winter: 'Winter, fluffed up',
  juvenile: 'Fledgling',
  wet: 'Just bathed',
}
const STATE_LABEL: Record<StateName, string> = { normal: 'Normal', curious: 'Curious', alert: 'Alert', rest: 'Resting', sleepy: 'Sleepy' }
const GROUPS: [string, ActionName[]][] = [
  ['Look and call', ['LookAround', 'TiltHead', 'LookUp', 'Alert', 'Freeze', 'Chirp', 'AlarmCall']],
  ['Hop and eat', ['Hop', 'HopSeries', 'TurnHopLeft', 'TurnHopRight', 'HopUp', 'HopDown', 'Peck', 'HandleSeed', 'Forage', 'WipeBill']],
  [
    'Fly',
    [
      'TakeOffGround',
      'TakeOffPerch',
      'EscapeFlight',
      'ShortFlight',
      'ClimbFlight',
      'FlapFlight',
      'BoundFlight',
      'BankLeft',
      'BankRight',
      'Approach',
      'Flare',
      'LandGround',
      'LandPerch',
    ],
  ],
  [
    'Groom',
    [
      'Regrip',
      'FoldWings',
      'FanTail',
      'Ruffle',
      'FluffUp',
      'SleekDown',
      'PreenChest',
      'PreenWing',
      'ScratchHead',
      'StretchWingLeg',
      'ShakeBody',
      'WaterBathe',
      'DustBathe',
    ],
  ],
  ['Rest', ['IdleGround', 'IdlePerch', 'Doze', 'Sleep', 'WakeUp']],
]
const KEYS: [string, string][] = [
  ['W A S D', 'Hold to hop about three times, look around, and go on. In the air: steer'],
  ['Shift', 'Keep hopping without a pause. In the air: speed up'],
  ['Ctrl or N', 'Short, careful hops. In the air: descend'],
  ['Space', 'Tap to hop, hold to take off. In the air: climb'],
  ['E', 'Fly to the selected spot or a nearby perch'],
  ['Q', 'Chirp and call'],
  ['F', 'Peck. Hold to forage'],
  ['G', 'Preen'],
  ['R', 'Stretch wing and leg'],
  ['T', 'Shake body'],
  ['Z', 'Sleep, wake up'],
  ['X', 'Alert. Hold for the alarm call'],
  ['C', 'Fluff up, back to normal'],
  ['B', 'Water bath, dust bath'],
  ['V', 'Change the view'],
  ['Drag, wheel', 'Orbit, zoom'],
  ['Click', 'Pick a seed, a perch or a landing spot. The gray cone makes a noise'],
]

/** The same for fingers */
const GESTURES: [string, string][] = [
  ['Left pad', 'Move. A slight tilt gives short, careful hops, and past the edge the bird hurries. In the air: steer'],
  ['Jump', 'Tap to hop, hold to take off. In the air: hold to climb'],
  ['Peck', 'Tap a seed first to choose it. Hold to forage'],
  ['Fly there', 'Tap a perch or the ground first, then this button'],
  ['Drag, pinch', 'Orbit, zoom'],
  ['Tap', 'Pick a seed, a perch or a landing spot. The gray cone makes a noise'],
]

/** Settings panel at the edge of the screen. The whole interface can be hidden for screenshots and recordings. */
export class Panel {
  readonly root = el('aside', { class: 'panel' })
  private readonly hud = el('table', { class: 'hud', hidden: true })
  private readonly now = el('p', { class: 'now' })
  private readonly notice = el('p', { class: 'notice' })
  private noticeAt = 0
  private readonly bar: HTMLElement
  private readonly pause: HTMLButtonElement
  private readonly toggle: HTMLButtonElement
  private readonly hide: HTMLButtonElement
  private readonly touch: Touch
  private frame = 0

  constructor(private readonly v: SparrowViewer) {
    const s = v.sparrow,
      layers = el('div', { class: 'tabs' }),
      actions = el('div', {})
    this.root.dataset.panel = ''
    for (const [k, label] of Object.entries(LAYERS) as [Layer, string][]) {
      const b = button(label, () => {
        v.setLayer(k)
        for (const c of layers.children) c.toggleAttribute('data-on', c === b)
        note.hidden = k !== 'muscle'
      })
      b.toggleAttribute('data-on', k === 'final')
      layers.append(b)
    }
    const note = el('p', {
      class: 'note',
      hidden: true,
      textContent: t(
        'The muscles are a diagram for understanding the movement. The red tint is derived from animation controls. It is not measured muscle force.',
      ),
    })
    for (const [name, list] of GROUPS)
      actions.append(
        el('h3', { textContent: t(name) }),
        el('div', { class: 'grid' }, ...list.map((n) => button(ACTIONS[n].label, () => this.play(n), n))),
      )

    this.pause = button('Pause', () => {
      v.paused = !v.paused
      this.pause.textContent = t(v.paused ? 'Resume' : 'Pause')
    })
    const auto = check('Act on its own', s.behavior.enabled, (x) => (s.behavior.enabled = x)),
      loop = check('Loop actions', false, (x) => {
        this.looping = x
        if (!x) v.loop = null
      }),
      over = (n: Channel | Channel[], x: number | null) => {
        for (const c of Array.isArray(n) ? n : [n])
          if (x === null) delete s.overrides[c]
          else s.overrides[c] = x
      }
    const phaseOn = check('Hold the phase', false, (x) => {
        s.phaseOverride = x ? phase.value() : null
        over(['flap', 'power', 'stroke', 'strokeCenter', 'plane', 'flex'], null)
        if (x) for (const [c, k] of [['flap', 1], ['power', 0.8], ['stroke', 2.3], ['strokeCenter', 0.15], ['plane', 0.35], ['flex', 1]] as const) over(c, k) // prettier-ignore
      }),
      phase = Object.assign(
        slider(
          'Phase',
          0,
          1,
          0,
          (x) => {
            if (phaseOn.input.checked) s.phaseOverride = x
          },
          { step: 0.005 },
        ),
        { value: () => +(phase.querySelector('input') as HTMLInputElement).value },
      )
    const plumage = (p: Partial<Plumage>) => v.setPlumage(p),
      late = (label: string, key: keyof Plumage, min: number, max: number) => {
        const x = slider(label, min, max, s.model.plumage[key], () => {}, { onEnd: (y) => plumage({ [key]: y }) })
        sliders.push([key, x])
        return x
      },
      sliders: [keyof Plumage, { set(v: number): void }][] = []
    const fluff = slider('Feather fluff', -1, 1, 0, (x) => s.setFluff(x)),
      free = button('Back to automatic', () => {
        s.setFluff(null)
        for (const k of Object.keys(s.overrides)) delete s.overrides[k as Channel]
        fluff.set(0)
        wing.set(0)
        tail.set(0)
        phaseOn.input.checked = false
        s.phaseOverride = null
      }),
      wing = slider('Wing spread', 0, 1, 0, (x) => {
        over(['foldL', 'foldR'], x ? 1 - x : null)
        over(['elbowL', 'elbowR', 'wristL', 'wristR'], x || null)
      }),
      tail = slider('Tail spread', 0, 1, 0, (x) => over('tailSpread', x || null))
    const light = (k: 'hour' | 'angle' | 'power' | 'back') => (x: number) => {
      v.light[k] = x
      v.relight()
    }
    const back = el('input', { type: 'color', value: v.light.background })
    back.oninput = () => {
      v.light.background = back.value
      v.relight()
    }
    const seed = el('input', { type: 'number', value: '20', min: '0', max: '999999' }),
      noise = (axis: 'x' | 'z') =>
        slider(
          axis === 'x' ? 'Noise, left/right (m)' : 'Noise, front/back (m)',
          -1.2,
          1.2,
          v.stage.noise.position[axis],
          (x) => (v.stage.noise.position[axis] = x),
        )

    this.root.append(
      el('header', {}, el('button', { type: 'button', class: 'close', textContent: t('Close'), onclick: () => this.open(false) }), el('h1', { textContent: t('Tree Sparrow') }), el('p', { textContent: t('Passer montanus, spring adult') })),
      row(el('strong', {}, button('Play the opening scene', () => v.playOpening())), button('Reset', () => v.reset())),
      row(this.pause, button('Step', () => {
        v.stepOnce()
        this.pause.textContent = t('Resume')
      }, 'Advance by 1/120 s'), auto),
      slider('Speed', 0.05, 2, 1, (x) => (v.speed = x), { step: 0.05, show: (x) => t('{0}x', x.toFixed(2)) }),
      this.now,
      layers,
      note,
      section('Camera', true,
        el('div', { class: 'grid three' }, ...(Object.keys(VIEWS) as View[]).map((k) => button(VIEWS[k].label, () => v.setView(k)))),
        el('h3', { textContent: t('Close-ups') }),
        el('div', { class: 'grid three' }, ...(Object.keys(FOCUS) as Focus[]).map((k) => button(FOCUS[k].label, () => v.orbit.look(k)))),
        row(check('Auto-rotate', false, (x) => (v.orbit.spin = x)), check('Follow the bird', true, (x) => (v.orbit.follow = x))),
      ),
      section('Actions', true, row(loop, choose('Mood', STATE_LABEL, 'normal', (x) => s.setState(x))), actions),
      section('Wingbeat phase', false, phaseOn, phase, el('p', { class: 'note', textContent: t('0 is the start of the downstroke, 0.52 the start of the upstroke.') })),
      section('Individual', false,
        choose('Plumage', PLUMAGE_LABEL, 'adultSpring', (x) => {
          v.setPlumage(x)
          for (const [k, w] of sliders) w.set(PLUMAGE[x][k])
        }),
        late('Build', 'build', 0.92, 1.08), late('Paleness', 'pale', 0, 1), late('Black patches', 'patch', 0, 1), late('Feather wear', 'wear', 0, 1), late('Yellow gape', 'billYellow', 0, 1),
      ),
      section('Feathers and eyes', false, fluff, slider('Wetness', 0, 1, 0, (x) => (s.anim.wet = x)), wing, tail, slider('Pupil', 0, 1, 0.5, (x) => over('pupil', x)), free),
      section('Light', false,
        slider('Time of day', 5, 19, v.light.hour, light('hour'), { step: 0.25, show: (x) => `${Math.floor(x)}:${`${Math.round((x % 1) * 60)}`.padStart(2, '0')}` }),
        slider('Direction', -180, 180, v.light.angle, light('angle'), { step: 1, show: (x) => `${x}°` }),
        slider('Intensity', 0.2, 1.8, v.light.power, light('power')),
        slider('Backlight', 0, 2, v.light.back, light('back')),
        el('label', { class: 'select' }, el('span', { textContent: t('Background') }), back),
      ),
      section('Stage', false,
        el('div', { class: 'checks' }, ...(Object.entries(PROPS) as [Prop, string][]).map(([k, name]) => check(name, true, (x) => v.stage.show(k, x)))),
        slider('Perch sway', 0, 1, 0, (x) => v.stage.twigs.forEach((t) => (t.sway = x))),
        noise('x'), noise('z'),
        row(button('Make a noise', () => v.makeNoise()), button('Scatter new seeds', () => v.stage.scatter())),
        el('h3', { textContent: t('Put on a perch') }),
        el('div', { class: 'grid' }, ...v.stage.twigs.map((t) => button(t.label, () => v.putOn(t))), button('Ground', () => v.putOn(null))),
        button('Fly to the distant perch', () => s.flyTo(v.stage.twigs[4])),
      ),
      section('Quality and sound', false,
        choose('Quality', { ultra: 'Ultra', high: 'High', medium: 'Medium', low: 'Low' } as Record<Quality, string>, s.model.quality, (x) => v.setQuality(x)),
        check('Less detail at a distance', true, (x) => {
          v.autoDetail = x
          if (!x) s.model.setDetail(s.model.quality)
        }),
        slider('Volume', 0, 1, v.voice.volume, (x) => {
          v.voice.unlock()
          v.voice.volume = x
          v.voice.apply()
        }),
        check('Mute', false, (x) => {
          v.voice.muted = x
          v.voice.apply()
        }),
        row(el('label', { class: 'select' }, el('span', { textContent: t('Random seed') }), seed), button('Start with this seed', () => {
          v.stage.scatter()
          s.reset({ seed: +seed.value || 0 })
          s.behavior.enabled = auto.input.checked = true
        })),
        button('Export GLB', () => void import('./Export.ts').then((m) => m.exportGLB(v)).then((r) => this.say(t('GLB exported ({0} MB)', (r.size / 1e6).toFixed(1))))),
      ),
      section('Debug overlays', false,
        el('div', { class: 'checks' }, ...(Object.entries(DEBUG) as [DebugKey, string][]).map(([k, name]) => check(name, false, (x) => (v.overlay.on[k] = x)))),
        check('Wireframe', false, (x) => v.setWireframe(x)),
        check('Statistics', false, (x) => (this.hud.hidden = !x)),
      ),
      section('Controls', false, keys('gestures', GESTURES), keys('keys', KEYS)),
    ) // prettier-ignore

    // On-screen buttons, for touch screens and for keys that clash with browser shortcuts
    const hold = (label: string, key: Parameters<typeof v.controller.press>[0]) => {
      const b = el('button', { type: 'button', textContent: t(label) })
      b.onpointerdown = (e) => {
        b.setPointerCapture(e.pointerId)
        v.voice.unlock()
        v.controller.press(key)
      }
      b.onpointerup = b.onpointercancel = () => v.controller.release(key)
      return b
    }
    this.bar = el(
      'div',
      { class: 'bar' },
      hold('Hop / fly', 'jump'),
      hold('Down / careful', 'slow'),
      hold('Peck', 'peck'),
      hold('Fly there', 'land'),
      hold('Chirp and call', 'chirp'),
    )
    this.bar.dataset.panel = ''
    const top = (label: string, f: () => void, kind = '') =>
      tappable(el('button', { type: 'button', class: `toggle ${kind}`, textContent: t(label) }), f)
    this.toggle = top('Settings', () => this.open(!!this.root.hidden))
    this.hide = top('Hide', () => {
      const touch = document.body.classList.contains('touch')
      this.clean(true)
      this.say(touch ? 'Tap the screen to bring the buttons back' : 'Press H to bring the buttons back', true)
    })
    // Phones have no room for the panel, so what people reach for most sits at the top
    const quick = el(
      'div',
      { class: 'quick' },
      this.toggle,
      top('Opening scene', () => v.playOpening(), 'scene'),
      top('View', () => v.nextView(), 'scene'),
      this.hide,
    )
    this.touch = new Touch(v)
    v.root.append(this.touch.stick, this.touch.pad, this.root, this.bar, quick, this.hud, this.notice)
    v.root.after(links())
    this.fingers(touching(), !touching())
    // A laptop with a touch screen gets the on-screen controls the first time the scene is touched. Not on a button:
    // the layout would change under the finger, and the touch would end somewhere else.
    addEventListener(
      'pointerdown',
      (e) => {
        if (e.pointerType !== 'touch' || document.body.classList.contains('touch')) return
        if (!(e.target as Element).closest('[data-panel], .quick, .links')) this.fingers(true)
      },
      true,
    )
    addEventListener('resize', () => this.fit())
    v.onTap = () => {
      if (!this.hidden) return false
      this.clean(false)
      return true
    }
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyH' && !(e.target as HTMLElement).closest('input, select')) this.clean(!document.body.classList.contains('clean'))
    })
    // Stop moving the bird when the pointer enters the panel
    this.root.addEventListener('pointerenter', (e) => e.pointerType !== 'touch' && v.controller.clear())
    v.onNotice = (text) => this.say(text)
    v.onFrame = () => this.update()
  }
  private looping = false
  private play(n: ActionName): void {
    this.v.voice.unlock()
    this.v.play(n)
    this.v.loop = this.looping ? n : null
  }
  /** Hidden with the button or the H key, so a tap brings the interface back. A page opened with ?clean stays clean. */
  private hidden = false
  clean(on: boolean, byUser = true): void {
    this.hidden = on && byUser
    document.body.classList.toggle('clean', on)
    // The strip at the bottom goes too, and the scene takes its place
    this.v.resize()
    this.fit()
  }
  /** Opens or closes the settings. On a phone they cover the on-screen controls. */
  open(on: boolean): void {
    const touch = document.body.classList.contains('touch')
    this.root.hidden = !on
    this.toggle.setAttribute('aria-expanded', `${on}`)
    // One short label on touch screens, so that the row at the top fits a phone
    this.toggle.textContent = t(touch ? 'Settings' : on ? 'Hide settings' : 'Show settings')
    document.body.classList.toggle('open', on)
    if (on) this.v.controller.clear()
    this.fit()
  }
  /** Shows the on-screen controls. The settings start closed, because the bird comes first on a small screen. */
  private fingers(on: boolean, open = !this.root.hidden): void {
    document.body.classList.toggle('touch', on)
    this.hide.textContent = t(on ? 'Hide' : 'Hide everything')
    this.open(open)
  }
  /** On touch screens, keeps the bird in the middle of the part the settings leave free */
  private fit(): void {
    const { v, root } = this,
      seen = document.body.classList.contains('touch') && !root.hidden && !document.body.classList.contains('clean'),
      r = root.getBoundingClientRect(),
      below = r.width > innerWidth * 0.9
    v.inset(seen && !below ? r.width : 0, seen && below ? v.root.getBoundingClientRect().bottom - r.top : 0)
  }
  /** Shows a short message. While the interface is hidden, only the ones marked `keep` appear. */
  say(text: string, keep = false): void {
    this.notice.textContent = t(text)
    this.notice.classList.toggle('keep', keep)
    this.noticeAt = performance.now()
    this.notice.classList.add('on')
  }
  private update(): void {
    this.touch.update()
    if (this.frame++ % 12) return
    const { v } = this,
      s = v.sparrow,
      name = s.current
    if (this.noticeAt && performance.now() - this.noticeAt > 2600) {
      this.notice.classList.remove('on')
      this.noticeAt = 0
    }
    const label = name === 'move' ? 'Moving' : name === 'script' ? 'Scripted scene' : name ? ACTIONS[name].label : 'Idle'
    const where = { stand: s.loco.perch ? 'on a perch' : 'on the ground', push: 'pushing off', air: 'airborne', flight: 'flying' }[
      s.loco.mode
    ]
    this.now.textContent = t('Now: {0} ({1})', t(label), t(where))
    if (this.hud.hidden) return
    const f = v.stats(),
      memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
    const rows: [string, string][] = [
      ['FPS', f.fps.toFixed(1)],
      ['Frame', t('median {0} ms, 95% {1} ms', f.median.toFixed(2), f.p95.toFixed(2))],
      ['CPU', t('median {0} ms', f.cpuMedian.toFixed(2))],
      ['GPU', f.gpuMedian === null ? t('not available') : t('median {0} ms', f.gpuMedian.toFixed(2))],
      ['Draw calls', `${f.calls}`],
      ['Triangles', f.triangles.toLocaleString()],
      ['Textures', t('{0}, geometries {1}', f.textures, f.geometries)],
      ['JS heap', memory ? `${(memory.usedJSHeapSize / 1e6).toFixed(0)} MB` : t('not available')],
      ['Speed over ground', t('{0} m/s, wing phase {1}', s.loco.vel.length().toFixed(2), (s.anim.get('phase') % 1).toFixed(2))],
    ]
    this.hud.replaceChildren(...rows.map(([k, x]) => el('tr', {}, el('th', { textContent: t(k) }), el('td', { textContent: x }))))
  }
}
