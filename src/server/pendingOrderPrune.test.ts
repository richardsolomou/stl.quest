import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../db/connection'
import { DrizzleRepository } from '../db/repository'
import { organization } from '../db/schema'
import { prunePendingOrders } from './pendingOrderPrune'

const DAY = 86_400_000

describe('prunePendingOrders', () => {
  let root: DrizzleRepository

  beforeEach(async () => {
    root = await DrizzleRepository.create(createDatabase(':memory:'))
  })

  afterEach(async () => {
    await root.close()
  })

  const order = (id: string, receivedAt: number) => ({ id, messageId: id, vendor: 'bambu-lab' as const, lines: [], receivedAt })

  it('deletes every workspace’s orders once their 30 days are up, resolved or not, and names the workspaces that lost one', async () => {
    for (const id of ['first', 'second', 'quiet'])
      await root.database.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() }).run()
    const first = await root.scoped('first')
    const second = await root.scoped('second')
    await first.receivePendingOrder(order('waiting', 1 * DAY))
    await first.receivePendingOrder(order('confirmed', 1 * DAY))
    await first.resolvePendingOrder('confirmed', 0, 2 * DAY)
    await second.receivePendingOrder(order('recent', 5 * DAY))
    const changed: string[] = []

    expect(await prunePendingOrders(root, 30 * DAY, (id) => changed.push(id))).toBe(0)
    expect(await prunePendingOrders(root, 31 * DAY, (id) => changed.push(id))).toBe(2)

    expect(changed).toEqual(['first'])
    expect(await first.listPendingOrders(-1)).toEqual([])
    expect((await second.listPendingOrders(-1)).map(({ id }) => id)).toEqual(['recent'])
    expect(await first.receivePendingOrder(order('confirmed', 31 * DAY))).toBe(true)
  })
})
