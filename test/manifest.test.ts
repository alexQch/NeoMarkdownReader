import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

interface CommandEntry {
  command: string
  title: string
  category?: string
  icon?: string
}

interface MenuEntry {
  command: string
  when?: string
}

const manifest = JSON.parse(
  readFileSync(join(process.cwd(), 'package.json'), 'utf8')
) as {
  contributes: {
    commands: CommandEntry[]
    menus: Record<string, MenuEntry[]>
  }
}

const commands = manifest.contributes.commands
const menus = manifest.contributes.menus

function label(command: CommandEntry): string {
  return command.category ? `${command.category}: ${command.title}` : command.title
}

describe('command surface', () => {
  it('every Neo command carries the category so the palette prefix matches', () => {
    const neoCommands = commands.filter((entry) =>
      entry.command.startsWith('neoMd.')
    )
    expect(neoCommands.length).toBeGreaterThan(0)
    for (const entry of neoCommands) {
      expect(entry.category, `${entry.command} needs a category`).toBe('Neo')
    }
  })

  it('offers the toggle under the expected palette label', () => {
    const toggle = commands.find((entry) => entry.command === 'neoMd.toggle')
    expect(toggle).toBeDefined()
    expect(label(toggle!)).toBe('Neo: Toggle Reader / Source')
  })

  it('does not hide the toggle from the command palette', () => {
    const entry = menus.commandPalette.find(
      (item) => item.command === 'neoMd.toggle'
    )
    expect(entry, 'toggle must be listed in the palette').toBeDefined()
    expect(entry!.when, 'toggle must not be gated by a when clause').toBeUndefined()
  })

  it('surfaces the toggle in the reader title bar', () => {
    const entry = menus['editor/title'].find(
      (item) => item.command === 'neoMd.toggle'
    )
    expect(entry).toBeDefined()
    expect(entry!.when).toContain('activeCustomEditorId')
    expect(entry!.when).toContain('neoMd.reader')
  })

  it('exposes the rate command in the palette', () => {
    const rate = commands.find((entry) => entry.command === 'neoMd.rate')
    expect(rate).toBeDefined()
    expect(label(rate!)).toBe('Neo: Rate and Review')
    const paletteEntry = menus.commandPalette.find(
      (item) => item.command === 'neoMd.rate'
    )
    expect(paletteEntry).toBeDefined()
    expect(paletteEntry!.when).toBeUndefined()
  })
})
