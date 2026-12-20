import { eq } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { DataMigration } from './types'

const deploymentSettings = sqliteTable('deployment_settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
})

const NATIVE_SOCIAL_SIGN_IN = 'native-social-sign-in'

/**
 * Turns off the switch releases before the app binding read, once, as the release that makes the app prove itself
 * arrives. A super admin could turn it on while any app on the phone could take a sign-in over; this release keeps its own
 * switch under another key, so the old one only ever matters to a replica still on an older release, or a rollback, which
 * would then serve that unchecked sign-in. Turning it on again is a choice made in this release, with the check in place.
 */
export const nativeSocialSignInOffMigration: DataMigration = {
  id: '0008_native_social_sign_in_off',
  after: 'native_app_keys',
  async run(database, log) {
    const stored = await database
      .select({ valueJson: deploymentSettings.valueJson })
      .from(deploymentSettings)
      .where(eq(deploymentSettings.key, NATIVE_SOCIAL_SIGN_IN))
      .get()
    if (!stored) return
    await database.delete(deploymentSettings).where(eq(deploymentSettings.key, NATIVE_SOCIAL_SIGN_IN)).run()
    if ((JSON.parse(stored.valueJson) as { enabled?: unknown }).enabled === true)
      log.warn({ event: 'native_social_sign_in_reset' }, 'turned provider sign-in in the mobile app off until the app can prove itself')
  },
}
