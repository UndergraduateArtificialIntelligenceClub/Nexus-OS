import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { requestOpenInFiles } from '@/apps/filesLink'
import { Files } from './App'
import { fixtureSource } from './source'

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
