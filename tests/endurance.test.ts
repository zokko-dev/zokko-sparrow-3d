import { describe, expect, it } from 'vitest'
import { bird } from './bird.ts'

describe('long-run stability', () => {
  it('runs for 5 minutes with finite values and without repeating one action too often', () => {
    const s = bird(14, true),
      seen = new Map<string, number>()
    // Skipping the bone solve does not change the decisions or the positions
    s.visible = false
    s.on((e) => e.type === 'action' && seen.set(e.name, (seen.get(e.name) ?? 0) + 1))
    for (let i = 0; i < 300 * 30; i++) {
      s.update(1 / 30)
      if (i % 3000 === 0) s.world.seeds.forEach((x) => (x.state = 'ground'))
    }
    expect(Number.isFinite(s.loco.pos.length())).toBe(true)
    expect(s.loco.pos.length()).toBeLessThan(6)
    expect(seen.size).toBeGreaterThan(9)
    const total = [...seen.values()].reduce((a, b) => a + b, 0)
    expect(Math.max(...seen.values()) / total).toBeLessThan(0.4)
  }, 60000)
})
