import type { PushSender } from '../adapters/expoPush'
import { messagesFor, type Locale } from '../core/i18n'
import { printReadyDestination, printReadyPush } from '../core/notifications'
import type { Notifier, Telemetry } from '../core/types'
import { logger } from './logger'
import type { DeliveryTracker } from './notifications'

/** Pushes a print-ready notice to every phone the requester registered, whatever email can do. */
export function pushNotifier(options: {
  sender: PushSender
  pushTokens: (userId: string) => Promise<string[]>
  workspaceId: string
  telemetry: Telemetry
  deliveries: DeliveryTracker
  /** The recipient's chosen language; undefined sends English. */
  recipientLocale: (userId: string) => Promise<Locale | undefined>
}): Notifier {
  const deliver: Notifier['printsReady'] = async (recipient, prints) => {
    try {
      const tokens = await options.pushTokens(recipient.id)
      if (tokens.length === 0) return
      const { title, body } = printReadyPush(messagesFor(await options.recipientLocale(recipient.id)).server.push, prints)
      const path = printReadyDestination(options.workspaceId)
      const accepted = await options.sender.send(tokens.map((to) => ({ to, title, body, path })))
      if (accepted === 0) return
      options.telemetry.capture(recipient.id, 'print_ready_push_sent', {
        request_count: prints.length,
        copy_count: prints.reduce((sum, print) => sum + print.count, 0),
        device_count: accepted,
      })
    } catch (error) {
      logger.warn({ err: error, event: 'print_ready_push_failed', workspace_id: options.workspaceId }, 'could not send a print-ready push')
      options.telemetry.exception(error, { event: 'print_ready_push_failed' })
    }
  }
  return {
    canSend: async () => true,
    printsReady: (recipient, prints) => options.deliveries.track(deliver(recipient, prints)),
    canEmail: async () => false,
    stageEmail: async () => undefined,
  }
}

/** Notifies through every channel that can, so one that cannot, such as email without a mail server, holds back none. */
export function everyChannel(channels: Notifier[]): Notifier {
  return {
    canSend: async () => (await Promise.all(channels.map((channel) => channel.canSend()))).some(Boolean),
    printsReady: async (recipient, prints) => {
      await Promise.all(channels.map((channel) => channel.printsReady(recipient, prints)))
    },
    canEmail: async () => (await Promise.all(channels.map((channel) => channel.canEmail()))).some(Boolean),
    stageEmail: async (email) => {
      await Promise.all(channels.map((channel) => channel.stageEmail(email)))
    },
  }
}
