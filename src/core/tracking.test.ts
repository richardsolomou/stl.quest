import { describe, expect, it } from 'vitest'
import { isTrackingToken, newTrackingToken, requestContact, trackingPath, trackingStages } from './tracking'
import { workflow } from './workflow'

describe('tracking links', () => {
  it('makes a different 43-character token every time', () => {
    const tokens = new Set(Array.from({ length: 50 }, newTrackingToken))
    expect(tokens.size).toBe(50)
    for (const token of tokens) expect(isTrackingToken(token)).toBe(true)
  })

  it('refuses anything not shaped like a token before it is looked up', () => {
    expect(isTrackingToken('short')).toBe(false)
    expect(isTrackingToken(`${'a'.repeat(42)}/`)).toBe(false)
    expect(isTrackingToken('a'.repeat(44))).toBe(false)
  })

  it('points at the public page', () => {
    expect(trackingPath('abc_-')).toBe('/track/abc_-')
  })

  it('lists every stage in workflow order, empty ones too', () => {
    const stages = trackingStages({ [workflow.statuses[1].id]: 2 } as never)
    expect(stages.map(({ id }) => id)).toEqual(workflow.statuses.map(({ id }) => id))
    expect(stages[1].count).toBe(2)
    expect(stages[0].count).toBe(0)
  })
})

describe('requestContact', () => {
  it('trims the name and normalizes the email', () => {
    expect(requestContact('  Ada Lovelace ', ' Ada@Example.COM ')).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' })
  })

  it('needs both a name and an address shaped like one', () => {
    expect(requestContact(' ', 'ada@example.com')).toBeUndefined()
    expect(requestContact('Ada', '')).toBeUndefined()
    expect(requestContact('Ada', 'ada@example')).toBeUndefined()
    expect(requestContact('Ada', 'ada example@example.com')).toBeUndefined()
    expect(requestContact('A'.repeat(101), 'ada@example.com')).toBeUndefined()
  })
})
