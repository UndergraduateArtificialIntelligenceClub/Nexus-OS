import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { requestOpenInFiles } from '@/apps/filesLink'
import { Files } from './App'
import { fixtureSource, type FileSource } from './source'

it('shows a roster link once, then starts at home the next time Files opens (#60)', async () => {
  requestOpenInFiles('fixture://artifacts/run-summary.txt')
  const linked = render(<Files size="4x2" mode="widget" instanceId="files-test" source={fixtureSource} />)
  expect((await screen.findAllByText(/run-summary\.txt/)).length).toBeGreaterThan(0)
  await screen.findByText(/summarize the retrieval run/)
  linked.unmount()

  render(<Files size="4x2" mode="widget" instanceId="files-test" source={fixtureSource} />)
  expect((await screen.findAllByText(/readme\.md/)).length).toBeGreaterThan(0)
  expect(screen.queryByText(/run-summary\.txt/)).toBeNull()
})

it('opens a report in a hidden artifact folder inside home, like the desktop app (#60)', async () => {
  // Tauri's $HOME/** scope skips dot-folders until the artifacts root grants access.
  let granted = false
  const hidden = '/home/me/app/.nexus_artifacts'
  const source: FileSource = {
    ...fixtureSource,
    kind: 'tauri',
    roots: () => [
      { id: 'home', label: 'home', home: async () => '/home/me' },
      { id: 'artifacts', label: 'artifacts', home: async () => { granted = true; return hidden } },
    ],
    readDir: async (path) => {
      if (!path.startsWith(hidden)) return []
      if (!granted) throw new Error('forbidden path')
      return [{ name: 'weekly.md', path: `${hidden}/weekly.md`, isDir: false }]
    },
    readText: async () => 'the real report body',
  }
  requestOpenInFiles(`${hidden}/weekly.md`)
  render(<Files instanceId="files-test" size="4x2" mode="widget" source={source} />)
  expect(await screen.findByText(/the real report body/)).toBeTruthy()
})
