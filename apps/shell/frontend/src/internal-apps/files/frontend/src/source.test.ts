import { describe, expect, it } from 'vitest'
import { classifyFile, viewerFor } from './fileTypes'
import { defaultFileSource, fixtureSource } from './source'

// The fixture source is the browser/test implementation of the same seam Tauri
// fills with the home directory. One fixture per viewer kind lives here.

describe('fixtureSource', () => {
  it('exposes two roots: home and the artifacts root', async () => {
    const roots = fixtureSource.roots()
    expect(roots.map((r) => r.id)).toEqual(['home', 'artifacts'])
    expect(roots[0].label).toBe('~ (Home)')
    expect(roots[1].label).toBe('⬡ (Nexus Artifacts)')
  })

  it('lists the home folder with files and a real subfolder', async () => {
    const home = await fixtureSource.roots()[0].home()
    const entries = await fixtureSource.readDir(home)
    const names = entries.map((entry) => entry.name)

    expect(names).toEqual(
      expect.arrayContaining(['design', 'readme.md', 'notes.txt', 'hello.ts', 'dot.png', 'tone.wav', 'clip.mp4', 'spec.pdf', 'bundle.zip']),
    )
    expect(entries.find((entry) => entry.name === 'design')?.isDir).toBe(true)
    expect(entries.find((entry) => entry.name === 'readme.md')?.size).toBeGreaterThan(0)
  })

  it('lists the artifacts root with engine-style outputs', async () => {
    const artifacts = await fixtureSource.roots()[1].home()
    const entries = await fixtureSource.readDir(artifacts)
    const names = entries.map((entry) => entry.name)

    expect(names).toEqual(expect.arrayContaining(['research-report.md', 'run-summary.txt']))
    expect(await fixtureSource.readText(`${artifacts}/research-report.md`)).toContain('# Local weather research')
  })

  it('keeps the two roots separate', async () => {
    const home = await fixtureSource.roots()[0].home()
    const artifacts = await fixtureSource.roots()[1].home()
    expect((await fixtureSource.readDir(home)).map((e) => e.name)).not.toContain('research-report.md')
    await expect(fixtureSource.readDir(`${artifacts}/design`)).rejects.toThrow(/no folder/)
  })

  it('navigates into a subfolder', async () => {
    const home = await fixtureSource.roots()[0].home()
    const entries = await fixtureSource.readDir(`${home}/design`)
    expect(entries.map((entry) => entry.name)).toEqual(['colors.md'])
    expect(await fixtureSource.readText(`${home}/design/colors.md`)).toContain('# Palette notes')
  })

  it('reads text and returns inline assets', async () => {
    const home = await fixtureSource.roots()[0].home()
    expect(await fixtureSource.readText(`${home}/readme.md`)).toContain('# Fixture workspace')
    expect(fixtureSource.assetUrl(`${home}/dot.png`)).toContain('dot.png')
    expect(fixtureSource.assetUrl(`${home}/tone.wav`)).toContain('tone.wav')
    expect(fixtureSource.assetUrl(`${home}/clip.mp4`)).toContain('clip.mp4')
  })

  it('refuses to read a binary as text or open it without the desktop app', async () => {
    const home = await fixtureSource.roots()[0].home()
    await expect(fixtureSource.readText(`${home}/dot.png`)).rejects.toThrow(/no text preview/)
    await expect(fixtureSource.openPath(`${home}/dot.png`)).rejects.toThrow(/desktop app/)
    expect(fixtureSource.canOpen).toBe(false)
  })

  it('has a fixture for every viewer kind', async () => {
    const home = await fixtureSource.roots()[0].home()
    const entries = await fixtureSource.readDir(home)
    const viewers = new Set(entries.filter((e) => !e.isDir).map((e) => viewerFor(classifyFile(e.name))))

    for (const kind of ['markdown', 'text', 'code', 'image', 'video', 'audio', 'unsupported'] as const) {
      expect(viewers.has(kind)).toBe(true)
    }
  })

  it('selects the fixture source outside Tauri', () => {
    expect(defaultFileSource().kind).toBe('fixture')
  })
})
