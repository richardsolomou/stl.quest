import { describe, expect, it } from 'vitest'
import { oneAtATime } from './oneAtATime'

describe('one at a time', () => {
  it('ignores a call while the last one runs, and takes the next one once it ends', async () => {
    const calls: string[] = []
    let finish = () => {}
    const run = oneAtATime(async (value: string) => {
      calls.push(value)
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    })
    const first = run('first')
    const ignored = run('second')
    finish()
    await Promise.all([first, ignored])
    const third = run('third')
    finish()
    await third
    expect(calls).toEqual(['first', 'third'])
  })

  it('takes the next call after one that failed', async () => {
    const calls: string[] = []
    const run = oneAtATime(async (value: string) => {
      calls.push(value)
      throw new Error(value)
    })
    await expect(run('first')).rejects.toThrow('first')
    await expect(run('second')).rejects.toThrow('second')
    expect(calls).toEqual(['first', 'second'])
  })
})
