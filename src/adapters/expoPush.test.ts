import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  expoPushSender,
  expoPushSenderFromEnvironment,
  MESSAGES_PER_REQUEST,
  PUSH_ATTEMPTS,
  PUSH_TTL_SECONDS,
  RECEIPT_DELAY_MS,
  type PushMessage,
} from './expoPush'
import { EXPO_ACCESS_TOKEN as ACCESS_TOKEN, FakeExpo } from './fakeExpo'

let expo: FakeExpo
let forgotten: string[]
let logs: { event: string; detail: Record<string, unknown> }[]
let waits: number[]
let deferred: { work: () => void; milliseconds: number }[]

beforeEach(async () => {
  expo = new FakeExpo()
  await expo.start()
  forgotten = []
  logs = []
  waits = []
  deferred = []
})

afterEach(async () => {
  await expo.stop()
})

function sender(accessToken = ACCESS_TOKEN) {
  return expoPushSender({
    accessToken,
    origin: expo.origin,
    onUnregistered: (tokens) => void forgotten.push(...tokens),
    log: (event, detail) => logs.push({ event, detail }),
    sleep: async (milliseconds) => void waits.push(milliseconds),
    later: (work, milliseconds) => void deferred.push({ work, milliseconds }),
  })
}

function message(device: string): PushMessage {
  return { to: `ExponentPushToken[${device}]`, title: 'Your print is ready', body: 'Open STL Quest to see it.', path: '/?workspace=w1' }
}

/** Runs the receipt check the sender left for later and waits for it to finish. */
async function checkReceipts() {
  const [check] = deferred.splice(0)
  check!.work()
  await expect.poll(() => expo.received.filter(({ path }) => path === 'getReceipts').length).toBeGreaterThan(0)
  await new Promise((resolve) => setImmediate(resolve))
}

describe('Expo push sender', () => {
  it('sends each message with its destination, sound, and a one-day lifetime', async () => {
    await sender().send([message('phone')])

    expect(expo.received[0]?.authorization).toBe(`Bearer ${ACCESS_TOKEN}`)
    expect(expo.sent()).toEqual([
      {
        to: 'ExponentPushToken[phone]',
        title: 'Your print is ready',
        body: 'Open STL Quest to see it.',
        data: { path: '/?workspace=w1' },
        sound: 'default',
        ttl: PUSH_TTL_SECONDS,
        channelId: 'default',
      },
    ])
  })

  it('splits messages into requests Expo accepts', async () => {
    const messages = Array.from({ length: 2 * MESSAGES_PER_REQUEST + 1 }, (_unused, index) => message(`device-${index}`))

    await sender().send(messages)

    expect(expo.received.map(({ body }) => (body as unknown[]).length)).toEqual([MESSAGES_PER_REQUEST, MESSAGES_PER_REQUEST, 1])
    expect(expo.sent().map(({ to }) => to)).toEqual(messages.map(({ to }) => to))
  })

  it('retries a rate limit with growing waits', async () => {
    expo.script('send', { status: 429 }, { status: 429 })

    await sender().send([message('phone')])

    expect(expo.received).toHaveLength(3)
    expect(waits).toEqual([1_000, 2_000])
    expect(deferred).toHaveLength(1)
  })

  it('does not resend a notice after a server error, since Expo may have sent part of it', async () => {
    expo.script('send', { status: 503 })

    await expect(sender().send([message('phone')])).resolves.toBe(0)

    expect(expo.received).toHaveLength(1)
    expect(waits).toEqual([])
    expect(logs).toEqual([{ event: 'push_request_refused', detail: { status: 503, attempt: 1 } }])
  })

  it('asks again for receipts after a server error', async () => {
    expo.script('getReceipts', { status: 502 })

    await sender().send([message('phone')])
    await checkReceipts()

    expect(expo.received.filter(({ path }) => path === 'getReceipts')).toHaveLength(2)
  })

  it('survives a send reply it cannot read', async () => {
    expo.script('send', { status: 200, body: { data: { ticket: 'not a list' } } }, { status: 200, body: { data: [null] } })

    await expect(sender().send([message('phone')])).resolves.toBe(0)
    await expect(sender().send([message('phone')])).resolves.toBe(0)

    expect(deferred).toEqual([])
  })

  it('still reads the rest of a receipt reply that holds an unreadable receipt', async () => {
    expo.script('getReceipts', {
      status: 200,
      body: {
        data: {
          'ticket-ExponentPushToken[odd]': null,
          'ticket-ExponentPushToken[gone]': { status: 'error', details: { error: 'DeviceNotRegistered' } },
        },
      },
    })
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => void rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    try {
      await sender().send([message('odd'), message('gone')])
      await checkReceipts()
    } finally {
      process.off('unhandledRejection', onRejection)
    }

    expect(rejections).toEqual([])
    expect(forgotten).toEqual(['ExponentPushToken[gone]'])
  })

  it('logs a receipt check that fails instead of leaving it to crash the process', async () => {
    const rejections: unknown[] = []
    const onRejection = (reason: unknown) => void rejections.push(reason)
    process.on('unhandledRejection', onRejection)
    try {
      await expoPushSender({
        accessToken: ACCESS_TOKEN,
        origin: expo.origin,
        onUnregistered: () => undefined,
        log: (event, detail) => logs.push({ event, detail }),
        sleep: () => Promise.reject(new RangeError('clock gone')),
        later: (work, milliseconds) => void deferred.push({ work, milliseconds }),
      }).send([message('phone')])
      expo.script('getReceipts', { status: 503 })
      await checkReceipts()
      await expect.poll(() => logs.map(({ event }) => event)).toContain('push_receipt_check_failed')
    } finally {
      process.off('unhandledRejection', onRejection)
    }

    expect(rejections).toEqual([])
    expect(logs.at(-1)).toEqual({ event: 'push_receipt_check_failed', detail: { error: 'RangeError' } })
  })

  it('does not resend a notice whose answer was lost, since the phones may already show it', async () => {
    expo.script('send', 'drop')

    await expect(sender().send([message('phone')])).resolves.toBe(0)

    expect(expo.received).toHaveLength(1)
    expect(logs).toEqual([expect.objectContaining({ event: 'push_request_failed' })])
  })

  it('asks again for receipts whose answer was lost', async () => {
    expo.script('getReceipts', 'drop')

    await sender().send([message('phone')])
    await checkReceipts()

    expect(expo.received.filter(({ path }) => path === 'getReceipts')).toHaveLength(2)
  })

  it('retries a rate limit', async () => {
    expo.script('send', { status: 429 })

    await sender().send([message('phone')])

    expect(expo.received).toHaveLength(2)
    expect(deferred).toHaveLength(1)
  })

  it('gives up quietly after its last attempt', async () => {
    expo.script('send', ...Array.from({ length: PUSH_ATTEMPTS }, () => ({ status: 429 })))

    await expect(sender().send([message('phone')])).resolves.toBe(0)

    expect(expo.received).toHaveLength(PUSH_ATTEMPTS)
    expect(deferred).toEqual([])
  })

  it('does not retry a request Expo refuses', async () => {
    await sender('wrong-token').send([message('phone')])

    expect(expo.received).toHaveLength(1)
    expect(logs).toEqual([{ event: 'push_request_refused', detail: { status: 401, attempt: 1 } }])
  })

  it('forgets a device Expo no longer knows when it sends', async () => {
    expo.script('send', {
      status: 200,
      body: {
        data: [
          {
            status: 'error',
            message: 'ExponentPushToken[gone] is not a registered push notification recipient',
            details: { error: 'DeviceNotRegistered' },
          },
          { status: 'ok', id: 'ticket-kept' },
        ],
      },
    })

    await expect(sender().send([message('gone'), message('kept')])).resolves.toBe(1)

    expect(forgotten).toEqual(['ExponentPushToken[gone]'])
  })

  it('checks receipts later and forgets devices that turn out to be gone', async () => {
    expo.receipts = {
      'ticket-ExponentPushToken[gone]': { status: 'error', details: { error: 'DeviceNotRegistered' } },
      'ticket-ExponentPushToken[throttled]': { status: 'error', details: { error: 'MessageRateExceeded' } },
      'ticket-ExponentPushToken[delivered]': { status: 'ok' },
    }
    await sender().send([message('gone'), message('throttled'), message('delivered')])
    expect(deferred.map(({ milliseconds }) => milliseconds)).toEqual([RECEIPT_DELAY_MS])
    expect(forgotten).toEqual([])

    await checkReceipts()

    expect(expo.received.at(-1)?.body).toEqual({
      ids: ['ticket-ExponentPushToken[gone]', 'ticket-ExponentPushToken[throttled]', 'ticket-ExponentPushToken[delivered]'],
    })
    expect(forgotten).toEqual(['ExponentPushToken[gone]'])
    expect(logs).toEqual([{ event: 'push_receipt_failed', detail: { error: 'MessageRateExceeded' } }])
  })

  it('keeps device tokens out of its logs', async () => {
    expo.script(
      'send',
      { status: 429, body: { errors: [{ message: 'ExponentPushToken[phone] failed' }] } },
      {
        status: 200,
        body: { data: [{ status: 'error', message: 'ExponentPushToken[phone]', details: { error: 'ExponentPushToken[phone]' } }] },
      },
    )

    await sender().send([message('phone')])

    expect(logs.map(({ event }) => event)).toEqual(['push_request_refused', 'push_ticket_failed'])
    expect(JSON.stringify(logs)).not.toContain('PushToken')
  })
})

describe('Expo push sender from the environment', () => {
  const options = { onUnregistered: () => undefined, log: () => undefined }

  it('stays off without an access token', () => {
    expect(expoPushSenderFromEnvironment(options, {})).toBeUndefined()
    expect(expoPushSenderFromEnvironment(options, { EXPO_PUSH_ACCESS_TOKEN: '  ' })).toBeUndefined()
  })

  it('sends with the access token it is given', () => {
    expect(expoPushSenderFromEnvironment(options, { EXPO_PUSH_ACCESS_TOKEN: ACCESS_TOKEN })).toBeDefined()
  })
})
