import { afterEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { memoryStorage, type KeyValueStorage } from '@/storage'
import { Notes } from './App'

// The notes widget against an in-memory storage backend: load, migrate the
// single-note formats, debounce a save, survive a close, switch between
// named documents, and say when a save fails.

const renderNotes = (storage: KeyValueStorage, saveDelay = 0) =>
  render(<Notes instanceId="test" size="2x2" mode="widget" storage={storage} saveDelay={saveDelay} />)

const openDocs = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /current note:/ }))
  return within(screen.getByRole('dialog', { name: 'notes documents' }))
}

afterEach(() => {
  window.localStorage.removeItem('nexus-notes')
})

describe('notes', () => {
  it('loads the stored note', async () => {
    renderNotes(memoryStorage({ 'notes/scratchpad': 'remember the milk' }))
    expect(await screen.findByDisplayValue('remember the milk')).toBeVisible()
    expect(screen.getByText('saved')).toBeVisible()
  })

  it('seeds scratchpad from the single-note key once', async () => {
    const storage = memoryStorage({ notes: 'remember the milk' })
    renderNotes(storage)

    expect(await screen.findByDisplayValue('remember the milk')).toBeVisible()
    await waitFor(() => expect(storage.snapshot()['notes/scratchpad']).toBe('remember the milk'))
    expect(storage.snapshot().notes).toBeUndefined()
  })

  it('migrates the old localStorage note once', async () => {
    window.localStorage.setItem('nexus-notes', 'from the old widget')
    const storage = memoryStorage()
    renderNotes(storage)

    expect(await screen.findByDisplayValue('from the old widget')).toBeVisible()
    await waitFor(() => expect(storage.snapshot()['notes/scratchpad']).toBe('from the old widget'))
    expect(window.localStorage.getItem('nexus-notes')).toBeNull()
  })

  it('debounces typing into one save and reports it', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage({ 'notes/scratchpad': '' })
    renderNotes(storage)

    await user.type(await screen.findByLabelText('Notes'), 'a short note')
    await waitFor(() => expect(storage.snapshot()['notes/scratchpad']).toBe('a short note'))
    expect(screen.getByText('saved')).toBeVisible()
    expect(screen.getByText(/3 words/)).toBeVisible()
  })

  it('flushes a pending save when the widget closes', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage({ 'notes/scratchpad': '' })
    const { unmount } = renderNotes(storage, 10_000)

    await user.type(await screen.findByLabelText('Notes'), 'closing time')
    unmount()
    await waitFor(() => expect(storage.snapshot()['notes/scratchpad']).toBe('closing time'))
  })

  it('switches between named documents from the title header', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage({ 'notes/scratchpad': 'scratch work', 'notes/meeting': 'action items' })
    renderNotes(storage)

    expect(await screen.findByDisplayValue('scratch work')).toBeVisible()
    const docs = await openDocs(user)
    await user.click(docs.getByRole('button', { name: 'meeting' }))

    expect(await screen.findByDisplayValue('action items')).toBeVisible()
  })

  it('lands a pending save on the document it belongs to when switching', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage({ 'notes/scratchpad': '', 'notes/meeting': 'agenda' })
    renderNotes(storage, 10_000)

    await user.type(await screen.findByLabelText('Notes'), 'typed, not saved yet')
    const docs = await openDocs(user)
    await user.click(docs.getByRole('button', { name: 'meeting' }))

    expect(await screen.findByDisplayValue('agenda')).toBeVisible()
    await waitFor(() => expect(storage.snapshot()['notes/scratchpad']).toBe('typed, not saved yet'))
  })

  it('creates a new untitled note and switches to it', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage({ 'notes/scratchpad': 'keep me' })
    renderNotes(storage)

    const docs = await openDocs(user)
    await user.click(docs.getByRole('button', { name: '+ new note' }))

    expect(await screen.findByDisplayValue('')).toBeVisible()
    await waitFor(() => expect(storage.snapshot()['notes/untitled']).toBe(''))
  })

  it('deletes the current note and lands on the next one', async () => {
    const user = userEvent.setup()
    const storage = memoryStorage({ 'notes/scratchpad': 'keep me', 'notes/meeting': 'drop me' })
    renderNotes(storage)

    const docs = await openDocs(user)
    await user.click(docs.getByRole('button', { name: 'meeting' }))
    expect(await screen.findByDisplayValue('drop me')).toBeVisible()

    const docs2 = await openDocs(user)
    await user.click(docs2.getByRole('button', { name: 'x delete this note' }))

    expect(await screen.findByDisplayValue('keep me')).toBeVisible()
    await waitFor(() => expect(storage.snapshot()['notes/meeting']).toBeUndefined())
  })

  it('keeps the text and shows an honest error when saving fails', async () => {
    const user = userEvent.setup()
    const base = memoryStorage({ 'notes/scratchpad': '' })
    const storage: KeyValueStorage = {
      ...base,
      write: async (key, value) => {
        if (key === 'notes/scratchpad' && value) throw new Error('disk full')
        await base.write(key, value)
      },
    }
    renderNotes(storage)

    await user.type(await screen.findByLabelText('Notes'), 'still here')
    expect(await screen.findByText("couldn't save")).toBeVisible()
    expect(screen.getByLabelText('Notes')).toHaveValue('still here')
  })
})
