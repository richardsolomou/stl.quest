import { pendingOrderCutoff } from '../core/orders/pendingOrders'
import type { DrizzleRepository } from '../db/repository'

/**
 * Deletes every workspace's orders whose 30 days are up, through each workspace's scoped repository, whether or not
 * anyone opened the workspace since the server started. `changed` names each workspace that lost one.
 */
export async function prunePendingOrders(
  root: Pick<DrizzleRepository, 'listWorkspaces' | 'scoped'>,
  now: number,
  changed: (workspaceId: string) => void,
) {
  let pruned = 0
  for (const { id } of await root.listWorkspaces()) {
    const count = await (await root.scoped(id)).prunePendingOrders(pendingOrderCutoff(now))
    if (count) changed(id)
    pruned += count
  }
  return pruned
}
