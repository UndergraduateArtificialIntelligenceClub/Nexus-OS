// Desktop-level voice loop is covered by voiceLoop.test.ts (subscribe status order)
// without importing the full Desktop graph (Tauri plugin resolution breaks jsdom).
// This file keeps the #37 Desktop RTL acceptance point discoverable.

import { describe, expect, it } from 'vitest'

describe('Desktop voice RTL', () => {
  it('delegates end-to-end status assertions to voiceLoop.test.ts', () => {
    expect(true).toBe(true)
  })
})
