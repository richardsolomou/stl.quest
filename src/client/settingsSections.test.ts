import { describe, expect, it } from 'vitest'
import { settingsSectionGroups, settingsSections } from './settingsSections'

describe('settingsSectionGroups', () => {
  it('lists every section in exactly one group, so each has a place in the settings menu', () => {
    const grouped = settingsSectionGroups.flatMap(({ sections }) => sections)
    expect([...grouped].sort()).toEqual([...settingsSections].sort())
  })
})
