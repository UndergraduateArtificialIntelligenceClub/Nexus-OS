import { beforeEach, describe, expect, it } from 'vitest'
import type { RunResponse } from '@/types/agentEvents'
import { createDesktopStore, defaultDesktop } from '@/wm/desktopStore'
import { setGridDensity } from '@/wm/layout'
import { assertValidDesk } from '@/wm/testing/gridInvariants'
import fixture from '../../../../../modules/ipc/fixtures/widgets.json'
import { loadBriefingInbox } from './briefingInbox'
import { getMedia, resetInboxForTests } from './mediaInbox'
import { asWidget, showRunWidgets } from './runWidgets'

const valid = (kind: string) => fixture.valid.find((w) => w.kind === kind)!
const reply = (...widgets: RunResponse['widgets']): RunResponse => ({ speech: 'Done.', widgets })
const emptyDesk = () => createDesktopStore({ instances: [], focusedId: null })

beforeEach(() => {
  localStorage.clear()
  setGridDensity('roomy')
  resetInboxForTests()
})

describe('widget contract (shared with the engine)', () => {
  it.each(fixture.valid.map((w) => [w.kind, w]))('accepts %s', (_kind, widget) => {
    expect(asWidget(widget)).toEqual(widget)
  })
  it.each(fixture.invalid.map((w) => [JSON.stringify(w), w]))('rejects %s', (_label, widget) => {
    expect(asWidget(widget)).toBeNull()
  })
})

describe('showRunWidgets', () => {
  it.each([
    ['article', 'reader'],
    ['image', 'reader'],
    ['video', 'video'],
  ] as const)('shows an %s in the %s widget', (kind, appId) => {
    const desk = emptyDesk()
    showRunWidgets(reply(valid(kind)), desk)
    expect(desk.find(appId)?.mode).toBe('widget')
    expect(getMedia(kind)).toEqual(valid(kind))
    assertValidDesk(desk.getState(), kind)
  })

  it.each(['weather', 'briefing'] as const)('shows a %s payload in the Briefing widget', (kind) => {
    const desk = emptyDesk()
    showRunWidgets(reply(valid(kind)), desk)
    expect(desk.find('briefing')?.mode).toBe('widget')
    expect(loadBriefingInbox()[kind]).toEqual(valid(kind))
    assertValidDesk(desk.getState(), kind)
  })

  it('hands a search page to the Browser', () => {
    const desk = emptyDesk()
    showRunWidgets(reply(valid('search')), desk)
    expect(desk.find('browser')?.mode).toBe('widget')
    expect(desk.getState().browserSearch).toMatchObject({
      query: 'desktop agents',
      page: { notice: 'One provider timed out.', results: [{ url: 'https://example.com/a' }] },
    })
  })

  it.each(['article', 'image', 'video'])('fits an %s and a search page on a full desk without overlaps', (kind) => {
    const desk = createDesktopStore(defaultDesktop())
    showRunWidgets(reply(valid('search'), valid(kind)), desk)
    const appId = kind === 'video' ? 'video' : 'reader'
    expect(desk.find(appId)?.mode).toBe('widget')
    expect(desk.find('browser')?.mode).toBe('widget')
    assertValidDesk(desk.getState(), kind)
  })

  it('skips widgets that break the contract and still shows the good ones', () => {
    const desk = emptyDesk()
    showRunWidgets(reply({ kind: 'hologram' }, { kind: 'search' }, valid('article')), desk)
    expect(desk.getState().instances.map((it) => it.appId)).toEqual(['reader'])
  })
})
