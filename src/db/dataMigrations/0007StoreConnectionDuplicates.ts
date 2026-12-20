import { and, asc, eq } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { DataMigration } from './types'

// Every column is named explicitly: drizzle caches key-derived names per table name, so a key-named column here would
// hide the live schema's other columns of this table for the rest of the process.
const storeConnections = sqliteTable('store_connections', {
  workspaceId: text('workspace_id').notNull(),
  id: text('id').notNull(),
  provider: text('provider').notNull(),
  shop: text('shop').notNull(),
  createdAt: integer('created_at').notNull(),
})

const storeProductLinks = sqliteTable('store_product_links', {
  workspaceId: text('workspace_id').notNull(),
  connectionId: text('connection_id').notNull(),
  productId: text('product_id').notNull(),
  printed: integer('printed').notNull(),
  modelRequestId: text('model_request_id'),
  consumableId: text('consumable_id'),
  updatedAt: integer('updated_at').notNull(),
})

/**
 * Keeps one connection per store in each workspace before a unique index holds it to that. Two connects racing for the
 * same store could both be kept, and each then recorded every order. The oldest stays; each later one is deleted and
 * logged, and its order lines go with it through their cascading foreign keys. A product it linked that the kept one has
 * not keeps that link on the kept connection, so an admin's setup survives; its other links go with it. The requests its
 * lines made stay, as deleting a connection leaves them.
 */
export const storeConnectionDuplicatesMigration: DataMigration = {
  id: '0007_store_connection_duplicates',
  after: 'store_order_requests',
  async run(database, log) {
    const connections = await database
      .select({
        workspaceId: storeConnections.workspaceId,
        id: storeConnections.id,
        provider: storeConnections.provider,
        shop: storeConnections.shop,
      })
      .from(storeConnections)
      .orderBy(asc(storeConnections.createdAt), asc(storeConnections.id))
      .all()
    const kept = new Map<string, string>()
    for (const connection of connections) {
      const store = JSON.stringify([connection.workspaceId, connection.provider, connection.shop])
      const keptId = kept.get(store)
      if (keptId === undefined) {
        kept.set(store, connection.id)
        continue
      }
      const { workspaceId, id } = connection
      const links = await database
        .select()
        .from(storeProductLinks)
        .where(and(eq(storeProductLinks.workspaceId, workspaceId), eq(storeProductLinks.connectionId, id)))
        .all()
      for (const link of links)
        await database
          .insert(storeProductLinks)
          .values({ ...link, connectionId: keptId })
          .onConflictDoNothing()
          .run()
      await database
        .delete(storeConnections)
        .where(and(eq(storeConnections.workspaceId, workspaceId), eq(storeConnections.id, id)))
        .run()
      log.warn(
        { event: 'store_connection_duplicate_removed', workspace_id: workspaceId, connection_id: id, provider: connection.provider },
        'removed a second connection to the same store; its webhook may still be set up in the store',
      )
    }
  },
}
