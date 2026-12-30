import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DesktopProvider, useDesktop, defaultDesktop } from '@/wm/desktopStore'
import { resetInboxForTests } from '@/apps/mediaInbox'
import { requestOpenInFiles } from '@/apps/filesLink'
import type { FileSource } from './source'
import { fixtureSource } from './source'
import { Files } from './App'

const readMediaInbox = () => {
  const raw = window.localStorage.getItem('nexus-media-v1')
  return raw ? JSON.parse(raw) : null
}

// The widget end-to-end against the fixture source: home → folder → back,
// jumping between the home and artifacts roots, selecting each preview kind,
// the 1x1 swap, and honest error/empty states.

const renderFiles = (size: '1x1' | '2x1' | '2x2' = '2x1', source: FileSource = fixtureSource, mode: 'widget' | 'fullscreen' = 'widget') =>
  render(<Files instanceId="test" size={size} mode={mode} source={source} />)

/** The breadcrumb bar's root chips (`~ (Home)` / `⬡ (Nexus Artifacts)`). */
const locations = () => within(screen.getByRole('group', { name: 'locations' }))

/** The crumb path (below the root chips). */
const path = (container: HTMLElement) => container.querySelector('.w-files-path') as HTMLElement

describe('files', () => {
  it('lists the home folder, folders first, with type marks', async () => {
    const { container } = renderFiles()
    const list = await screen.findByRole('list', { name: 'files' })
    const rows = within(list).getAllByRole('button')

    expect(rows[0]).toHaveTextContent('design')
    expect(rows[1]).toHaveTextContent('bundle.zip')
    expect(within(list).getByText('readme.md')).toBeVisible()
    expect(within(list).getByText('[m]')).toBeVisible()
    expect(within(path(container)).getByRole('button', { name: '~ (Home)' })).toHaveAttribute('aria-current', 'location')
    expect(locations().getByRole('button', { name: '~ (Home)' })).toHaveAttribute('aria-pressed', 'true')
    expect(locations().getByRole('button', { name: '⬡ (Nexus Artifacts)' })).not.toHaveAttribute('aria-pressed')
    expect(screen.getByText('fixture', { selector: '.w-files-source' })).toBeVisible()
  })

  it('jumps to the artifacts root and back through the chips', async () => {
    const user = userEvent.setup()
    const { container } = renderFiles()

    await user.click(locations().getByRole('button', { name: '⬡ (Nexus Artifacts)' }))
    expect(await screen.findByRole('button', { name: /research-report\.md/ })).toBeVisible()
    expect(within(path(container)).getByRole('button', { name: '⬡ (Nexus Artifacts)' })).toHaveAttribute('aria-current', 'location')
    expect(locations().getByRole('button', { name: '⬡ (Nexus Artifacts)' })).toHaveAttribute('aria-pressed', 'true')

    await user.click(locations().getByRole('button', { name: '~ (Home)' }))
    expect(await screen.findByRole('button', { name: /readme\.md/ })).toBeVisible()
  })

  it('reads an artifact file into the reader inbox', async () => {
    const user = userEvent.setup()
    renderFiles()

    await user.click(locations().getByRole('button', { name: '⬡ (Nexus Artifacts)' }))
    await user.click(await screen.findByRole('button', { name: /run-summary\.txt/ }))

    const inbox = readMediaInbox()
    expect(inbox?.article?.blocks[0].text).toContain('Status: completed')
  })

  it('opens a folder and comes back through the breadcrumb', async () => {
    const user = userEvent.setup()
    const { container } = renderFiles()

    await user.click(await screen.findByRole('button', { name: 'design' }))
    expect(await screen.findByRole('button', { name: /colors\.md/ })).toBeVisible()

    await user.click(within(path(container)).getByRole('button', { name: '~ (Home)' }))
    expect(await screen.findByRole('button', { name: /readme\.md/ })).toBeVisible()
  })

  it('opens a selected markdown file in the reader inbox', async () => {
    const user = userEvent.setup()
    renderFiles()

    await user.click(await screen.findByRole('button', { name: /readme\.md/ }))

    const inbox = readMediaInbox()
    expect(inbox?.article?.title).toContain('readme.md')
    expect(inbox?.article?.blocks[0].text).toContain('Fixture workspace')
  })

  it('opens a selected image in the reader inbox', async () => {
    const user = userEvent.setup()
    renderFiles()

    await user.click(await screen.findByRole('button', { name: /dot\.png/ }))

    const inbox = readMediaInbox()
    expect(inbox?.image?.src).toContain('dot.png')
  })

  it('opens video and audio in the video inbox', async () => {
    const user = userEvent.setup()
    renderFiles()

    await user.click(await screen.findByRole('button', { name: /clip\.mp4/ }))
    expect(readMediaInbox()?.video?.src).toContain('clip.mp4')

    await user.click(screen.getByRole('button', { name: /tone\.wav/ }))
    expect(readMediaInbox()?.video?.src).toContain('tone.wav')
  })

  it('shows metadata and an open-with hint for a PDF', async () => {
    const user = userEvent.setup()
    renderFiles()

    await user.click(await screen.findByRole('button', { name: /spec\.pdf/ }))
    expect(await screen.findByText(/pdf document/)).toBeVisible()
    expect(screen.getByText(/open it with your system app/)).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'preview spec.pdf' })).getByText('130 B')).toBeVisible()
  })

  it('opens notes in the reader inbox from 1x1 layout', async () => {
    const user = userEvent.setup()
    renderFiles('1x1')

    await user.click(await screen.findByRole('button', { name: /notes\.txt/ }))

    const inbox = readMediaInbox()
    expect(inbox?.article?.title).toContain('notes.txt')
    expect(inbox?.article?.blocks[0].text).toContain('Nexus OS fixture notes')
  })

  it('shows an error and retries the folder read', async () => {
    const user = userEvent.setup()
    let calls = 0
    const source: FileSource = {
      ...fixtureSource,
      async readDir(path) {
        calls++
        if (calls === 1) throw new Error('permission denied')
        return fixtureSource.readDir(path)
      },
    }
    renderFiles('2x1', source)

    expect(await screen.findByRole('alert')).toHaveTextContent('permission denied')
    await user.click(screen.getByRole('button', { name: 'try again' }))
    expect(await screen.findByRole('button', { name: /readme\.md/ })).toBeVisible()
  })

  it('retries the home lookup when it fails', async () => {
    const user = userEvent.setup()
    let calls = 0
    const source: FileSource = {
      ...fixtureSource,
      roots: () => [
        {
          id: 'home',
          label: '~ (Home)',
          async home() {
            calls++
            if (calls === 1) throw new Error('no home folder')
            return fixtureSource.roots()[0].home()
          },
        },
        ...fixtureSource.roots().slice(1),
      ],
    }
    renderFiles('2x1', source)

    expect(await screen.findByRole('alert')).toHaveTextContent('no home folder')
    await user.click(screen.getByRole('button', { name: 'try again' }))
    expect(await screen.findByRole('button', { name: /readme\.md/ })).toBeVisible()
  })

  it('shows an empty folder honestly', async () => {
    renderFiles('2x1', { ...fixtureSource, readDir: async () => [] })
    expect(await screen.findByText('this folder is empty.')).toBeVisible()
  })

  it('opens documents, images, and videos in their respective widgets even on a full desk', async () => {
    localStorage.clear()
    resetInboxForTests()
    const user = userEvent.setup()

    function DeskProbe() {
      const { state } = useDesktop()
      const openApps = state.instances.filter((i) => i.mode !== 'minimized' && !i.exiting).map((i) => i.appId)
      return <output data-testid="open-apps">{openApps.join(',')}</output>
    }

    render(
      <DesktopProvider initial={defaultDesktop()} backend={null}>
        <Files instanceId="files-1" size="2x1" mode="widget" source={fixtureSource} />
        <DeskProbe />
      </DesktopProvider>,
    )

    // Image opens reader widget using resolved assetUrl, not raw path.
    await user.click(await screen.findByRole('button', { name: /dot\.png/ }))
    expect(screen.getByTestId('open-apps').textContent).toContain('reader')
    expect(readMediaInbox()?.image?.src).not.toContain('fixture://')

    // Video opens video widget using resolved assetUrl.
    await user.click(screen.getByRole('button', { name: /clip\.mp4/ }))
    expect(screen.getByTestId('open-apps').textContent).toContain('video')
    expect(readMediaInbox()?.video?.src).not.toContain('fixture://')

    // PDF opens reader/document widget instead of inline preview inside Files.
    await user.click(screen.getByRole('button', { name: /spec\.pdf/ }))
    expect(screen.queryByRole('region', { name: 'preview spec.pdf' })).toBeNull()
    expect(JSON.parse(window.localStorage.getItem('nexus-media-doc-v1')!)).toMatchObject({
      kind: 'document',
      title: 'spec.pdf',
      docType: 'pdf',
    })
  })

  it('navigates to an artifact path requested by the roster (#60)', async () => {
    const { container } = renderFiles('2x1')
    await screen.findByRole('button', { name: /readme\.md/ })

    requestOpenInFiles('fixture://artifacts/research-report.md')

    expect(await screen.findByRole('button', { name: /research-report\.md/ })).toBeVisible()
    expect(within(path(container)).getByRole('button', { name: '⬡ (Nexus Artifacts)' }))
      .toHaveAttribute('aria-current', 'location')
    expect(screen.getByRole('region', { name: 'preview research-report.md' })).toBeInTheDocument()
  })
})
