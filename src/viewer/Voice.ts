import chirpFile from './chirp.mp3?inline'

/**
 * Calls. The chirp is a short sound file, small enough to be part of the program. See the README for where it comes from.
 * The alarm call, a harsh and rapidly trembling rattle, is synthesized on the fly.
 */
export class Voice {
  private context: AudioContext | null = null
  private out: GainNode | null = null
  volume = 0.5
  muted = false
  private sample: AudioBuffer | null = null

  constructor() {
    void this.load()
  }
  /** Decodes the chirp before audio is allowed to play, so that it is ready for the first tap */
  private async load(): Promise<void> {
    try {
      const file = await (await fetch(chirpFile)).arrayBuffer()
      this.sample = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(file)
    } catch {
      // The synthesized chirp takes over
    }
  }

  /** The latest call that came before audio was running, and when. The first tap on a phone is often the Chirp button itself. */
  private missed: { play: () => void; at: number } | null = null

  /** Sets up audio after the first user input, because browsers block autoplay */
  unlock(): void {
    const c = this.context
    if (c) {
      // Safari also has an "interrupted" state, after the screen was locked or another app was used
      if (c.state !== 'running' && c.state !== 'closed') c.resume().catch(() => {})
      return
    }
    try {
      this.context = new AudioContext()
      this.context.onstatechange = () => {
        const m = this.missed
        if (this.context?.state !== 'running' || !m) return
        this.missed = null
        if (performance.now() - m.at < 1000) m.play()
      }
      this.out = this.context.createGain()
      this.out.connect(this.context.destination)
      this.apply()
    } catch {
      // Where audio is not available, carry on without sound
    }
  }
  apply(): void {
    if (this.out && this.context) this.out.gain.setTargetAtTime(this.muted ? 0 : this.volume * 0.5, this.context.currentTime, 0.02)
  }
  chirp(pan = 0): void {
    if (this.sample) this.play(this.sample, pan)
    // A short whistle that sweeps quickly up and down between about 2.5 and 5 kHz
    else this.tone([[0, 2700], [0.018, 4900], [0.05, 4100], [0.085, 2900], [0.105, 3300]], 0.112, 0.9, 0, pan) // prettier-ignore
  }
  alarm(pan = 0): void {
    this.tone(
      [
        [0, 3300],
        [0.03, 3900],
        [0.12, 3500],
      ],
      0.14,
      0.6,
      105,
      pan,
    )
  }
  /** The output to play on, or null if there is none yet. Then the call waits for audio to start. */
  private ready(again: () => void): { c: AudioContext; out: GainNode } | null {
    const { context: c, out } = this
    if (this.muted) return null
    if (c && out && c.state === 'running') return { c, out }
    this.missed = { play: again, at: performance.now() }
    return null
  }
  private play(sample: AudioBuffer, pan: number): void {
    const on = this.ready(() => this.play(sample, pan))
    if (!on) return
    const source = on.c.createBufferSource(),
      level = on.c.createGain(),
      place = on.c.createStereoPanner()
    source.buffer = sample
    // No two chirps are quite the same
    source.playbackRate.value = 0.96 + Math.random() * 0.08
    level.gain.value = 0.88 + Math.random() * 0.12
    place.pan.value = Math.max(-0.8, Math.min(0.8, pan))
    source.connect(level).connect(place).connect(on.out)
    source.start()
  }
  private tone(freq: readonly (readonly [number, number])[], length: number, level: number, rattle: number, pan: number): void {
    const on = this.ready(() => this.tone(freq, length, level, rattle, pan))
    if (!on) return
    const { c, out } = on,
      t = c.currentTime + 0.004,
      jitter = 0.94 + Math.random() * 0.12,
      env = c.createGain(),
      place = c.createStereoPanner()
    place.pan.value = Math.max(-0.8, Math.min(0.8, pan))
    env.gain.setValueAtTime(0, t)
    env.gain.linearRampToValueAtTime(level, t + 0.009)
    env.gain.setValueAtTime(level, t + length * 0.55)
    env.gain.exponentialRampToValueAtTime(0.001, t + length)
    env.connect(place).connect(out)
    // Fundamental and weak harmonics
    for (const [k, a] of [
      [1, 0.5],
      [2, 0.16],
      [3, 0.05],
    ] as const) {
      const o = c.createOscillator(),
        g = c.createGain()
      freq.forEach(([at, f], i) =>
        i ? o.frequency.exponentialRampToValueAtTime(f * jitter * k, t + at) : o.frequency.setValueAtTime(f * jitter * k, t),
      )
      g.gain.value = a
      if (rattle) {
        const m = c.createOscillator(),
          d = c.createGain()
        m.type = 'square'
        m.frequency.value = rattle * jitter
        d.gain.value = a * 0.8
        m.connect(d).connect(g.gain)
        m.start(t)
        m.stop(t + length)
      }
      o.connect(g).connect(env)
      o.start(t)
      o.stop(t + length + 0.01)
    }
  }
  dispose(): void {
    void this.context?.close()
    this.context = this.out = null
  }
}
