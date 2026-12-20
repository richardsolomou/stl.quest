import { and, eq } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { DataMigration } from './types'

const settings = sqliteTable('settings', {
  workspaceId: text('workspace_id').notNull(),
  key: text('key').notNull(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

/**
 * Closes each stored request form that was not live before forms opened without prices. A form used to open only with
 * prices shown and rates saved, so a form switched on without them stayed hidden; it now opens as soon as it is switched
 * on, and it must not start taking requests on upgrade without an admin opening it again.
 */
export const closedRequestFormsMigration: DataMigration = {
  id: '0008_closed_request_forms',
  after: 'public_request_submissions',
  async run(database, log) {
    const forms = await database.select().from(settings).where(eq(settings.key, 'request-form')).all()
    for (const row of forms) {
      const form = JSON.parse(row.valueJson) as Record<string, unknown>
      if (form.enabled !== true) continue
      const priced = await database
        .select({ key: settings.key })
        .from(settings)
        .where(and(eq(settings.workspaceId, row.workspaceId), eq(settings.key, 'price_calculator')))
        .get()
      if (form.showPrices === true && priced) continue
      await database
        .update(settings)
        .set({ valueJson: JSON.stringify({ ...form, enabled: false }), updatedAt: Date.now() })
        .where(and(eq(settings.workspaceId, row.workspaceId), eq(settings.key, row.key)))
        .run()
      log.info(
        { event: 'request_form_closed_on_upgrade', workspace_id: row.workspaceId },
        'closed a request form that was hidden before forms opened without prices',
      )
    }
  },
}
