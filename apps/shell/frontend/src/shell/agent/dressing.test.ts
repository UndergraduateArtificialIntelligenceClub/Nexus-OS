import { describe, expect, it } from 'vitest'
import { effectiveDressing } from './dressing'

describe('effective orb dressing (#56)', () => {
  it('lets either source ask for attention, with error winning', () => {
    expect(effectiveDressing('idle', 'quiet')).toBe('quiet')
    expect(effectiveDressing('speaking', 'quiet')).toBe('working')
    expect(effectiveDressing('idle', 'working')).toBe('working')
    expect(effectiveDressing('thinking', 'error')).toBe('error')
    expect(effectiveDressing('error', 'quiet')).toBe('error')
  })
})
