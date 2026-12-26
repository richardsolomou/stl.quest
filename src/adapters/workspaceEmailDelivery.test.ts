import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createTransport: vi.fn(() => ({ sendMail: vi.fn(async () => ({})), verify: vi.fn(async () => true) })),
  resolvePublicAddress: vi.fn(async () => '198.51.100.7'),
}))
vi.mock('nodemailer', () => ({ createTransport: mocks.createTransport }))
vi.mock('./outbound', () => ({ resolvePublicAddress: mocks.resolvePublicAddress }))

import { workspaceEmailDelivery } from './email'

const smtp = { from: 'shop@example.com', host: 'smtp.example.com', port: 587, secure: false }

beforeEach(() => vi.clearAllMocks())

describe('hosted workspace mail server', () => {
  it('connects to the checked address while verifying TLS for the hostname', async () => {
    await workspaceEmailDelivery(smtp, true).verify()
    expect(mocks.createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: '198.51.100.7', servername: 'smtp.example.com' }))
  })

  it('bounds each exchange with the SMTP timeout', async () => {
    await workspaceEmailDelivery(smtp, true).verify()
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 20_000 }),
    )
  })

  it('checks the address again for every message', async () => {
    const delivery = workspaceEmailDelivery(smtp, true)
    await delivery.send({ kind: 'invite', to: 'a@example.com', subject: 's', text: 't' })
    await delivery.send({ kind: 'invite', to: 'b@example.com', subject: 's', text: 't' })
    expect(mocks.resolvePublicAddress).toHaveBeenCalledTimes(2)
  })

  it('leaves a self-hosted workspace server unresolved', async () => {
    await workspaceEmailDelivery(smtp, false).verify()
    expect([mocks.resolvePublicAddress.mock.calls.length, mocks.createTransport.mock.calls[0]]).toEqual([
      0,
      [expect.objectContaining({ host: 'smtp.example.com' })],
    ])
  })
})
