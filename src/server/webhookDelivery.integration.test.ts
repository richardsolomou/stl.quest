import http from 'node:http'
import Redis from 'ioredis'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RedisLocker } from '../adapters/distributedUploads'
import { PostgreSQLBackend } from '../db/backends/postgres'
import { DrizzleRepository } from '../db/repository'
import { user, webhookDeliveries } from '../db/schema'
import { startLeasedSweep } from './leasedSweep'
import { deliverDueWebhooks, webhookEndpointInput } from './webhooks'
import { webhookSender } from './webhookSender'

const redisUrl = process.env.DISTRIBUTED_TEST_REDIS_URL
const databaseUrl = process.env.DISTRIBUTED_TEST_POSTGRES_URL
const describeDistributed = redisUrl && databaseUrl ? describe : describe.skip
const EVENTS = 30

/** Two replicas: each with its own database pool and Redis connection, sharing one PostgreSQL database. */
describeDistributed('webhook delivery across replicas', () => {
  const replicas: { repository: DrizzleRepository; redis: Redis; locker: RedisLocker }[] = []
  const received: string[] = []
  let server: http.Server
  let url: string

  beforeAll(async () => {
    vi.stubEnv('INTEGRATIONS_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64url'))
    const database = postgres(databaseUrl!, { max: 1 })
    await database`DROP SCHEMA public CASCADE`
    await database`DROP SCHEMA IF EXISTS drizzle CASCADE`
    await database`CREATE SCHEMA public`
    await database.end()
    // Both lockers share one prefix, so they contend for the same lease as replicas of one deployment do.
    const prefix = `stlquest:webhooks-test:${crypto.randomUUID()}:`
    for (let index = 0; index < 2; index++) {
      const repository = await DrizzleRepository.create(PostgreSQLBackend.open(databaseUrl!))
      const redis = new Redis(redisUrl!, { lazyConnect: true, maxRetriesPerRequest: 2 })
      await redis.connect()
      replicas.push({ repository, redis, locker: new RedisLocker(redis, prefix) })
    }
    const now = new Date()
    await replicas[0].repository.database
      .insert(user)
      .values({
        id: 'owner',
        name: 'Owner',
        email: 'owner@example.com',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
        role: 'requester',
      })
      .run()
    server = http.createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      // A slow receiver widens the window in which the other replica could pick up the same delivery.
      request.on('end', () =>
        setTimeout(() => {
          received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).id)
          response.writeHead(204).end()
        }, 20),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/hooks`
  }, 60_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await new Promise((resolve) => server?.close(resolve))
    for (const { repository, redis } of replicas) {
      await repository.close()
      await redis.quit()
    }
  })

  // Each scenario starts from a fresh endpoint with no deliveries, so either one runs alone.
  beforeEach(async () => {
    const [{ repository }] = replicas
    for (const { id } of await repository.listWebhookEndpoints()) await repository.deleteWebhookEndpoint(id)
    await repository.createWebhookEndpoint(
      webhookEndpointInput({ url, events: ['request.created'] }, { publicOnly: false }).endpoint,
      Date.now(),
    )
    received.length = 0
  })

  async function recordEvents(count: number) {
    const [{ repository }] = replicas
    for (let index = 0; index < count; index++)
      await repository.createRequest({
        name: `Print ${index}`,
        quantity: 1,
        ownerUserId: 'owner',
        sourceUrl: 'https://models.example.com/print',
      })
  }

  async function settled() {
    const rows = await replicas[0].repository.database.select().from(webhookDeliveries).all()
    return rows.length > 0 && rows.every((row) => row.status !== 'pending')
  }

  it('never sends one delivery from both replicas at once while they run the leased sweep', async () => {
    const [first] = replicas
    await recordEvents(EVENTS)
    const sweeps = replicas.map(({ repository, locker }) =>
      startLeasedSweep({
        lockId: 'webhook-delivery',
        sweep: async () => await deliverDueWebhooks(repository, { send: webhookSender({ guarded: false }) }),
        intervalMs: 10,
        workLocker: locker,
        onError: (error) => {
          throw error
        },
      }),
    )
    try {
      await vi.waitFor(async () => expect(await settled()).toBe(true), { timeout: 30_000, interval: 50 })
    } finally {
      await Promise.all(sweeps.map((sweep) => sweep.stop()))
    }
    expect(received).toHaveLength(EVENTS)
    expect(new Set(received).size).toBe(EVENTS)
    const rows = await first.repository.database.select().from(webhookDeliveries).all()
    expect(rows.every((row) => row.status === 'succeeded' && row.attempts === 1)).toBe(true)
  }, 60_000)

  it('never sends one attempt twice even without the lease, since each attempt is claimed first', async () => {
    await recordEvents(EVENTS)
    const send = webhookSender({ guarded: false })
    while (!(await settled())) await Promise.all(replicas.map(async ({ repository }) => await deliverDueWebhooks(repository, { send })))
    expect(received).toHaveLength(EVENTS)
    expect(new Set(received).size).toBe(EVENTS)
  }, 60_000)
})
