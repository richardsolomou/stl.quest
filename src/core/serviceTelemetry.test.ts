import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalAssetStore } from '../adapters/filesystem'
import { UploadStaging } from '../adapters/staging'
import { createDatabase } from '../db'
import { DrizzleRepository } from '../db/repository'
import { member, user } from '../db/schema'
import type { Consumable } from './consumables'
import { DEFAULT_REQUEST_FORM_SETTINGS } from './requestForm'
import { STLQuestService } from './services'
import type { Identity } from './types'

const admin: Identity = { id: 'admin', email: 'op@example.com', name: 'Admin', role: 'admin' }
const pla: Consumable = { id: 'pla', kind: 'filament', name: 'PLA · Red', colour: { name: 'Red', hex: '#ff0000' }, pricePerKg: 22 }

describe('settings and integration events', () => {
  let root: string
  let repository: DrizzleRepository
  let service: STLQuestService
  const capture = vi.fn()
  const captured = (event: string) => (capture.mock.calls as unknown[][]).filter(([, name]) => name === event)

  beforeEach(async () => {
    capture.mockClear()
    root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stlquest-service-telemetry-'))
    repository = await DrizzleRepository.create(createDatabase(':memory:'))
    const now = new Date()
    await repository.database
      .insert(user)
      .values({ id: admin.id, name: admin.name, email: admin.email, emailVerified: true, createdAt: now, updatedAt: now })
      .run()
    service = new STLQuestService(
      repository,
      new LocalAssetStore(path.join(root, 'assets')),
      new UploadStaging(path.join(root, 'staging')),
      { publish: vi.fn() },
      { capture, exception: vi.fn() },
      { remove: async () => undefined },
    )
  })
  afterEach(async () => {
    await repository.close()
    await fs.promises.rm(root, { recursive: true, force: true })
  })

  it('describes the public form’s settings without its note, colour, or sites', async () => {
    await service.saveRequestFormSettings(admin, {
      ...DEFAULT_REQUEST_FORM_SETTINGS,
      enabled: true,
      priceNote: 'Ask Ada',
      embedOrigins: ['https://shop.example'],
    })
    expect(captured('request_form_settings_saved')).toEqual([
      [
        admin.id,
        'request_form_settings_saved',
        {
          enabled: true,
          was_enabled: false,
          show_prices: false,
          has_minimum_order: false,
          has_price_note: true,
          has_accent: false,
          embed_site_count: 1,
        },
      ],
    ])
  })

  it('counts slicer quotes being turned on', async () => {
    await service.saveSlicerQuoteSettings({ enabled: true }, admin)
    expect(captured('slicer_quotes_changed')).toEqual([[admin.id, 'slicer_quotes_changed', { enabled: true }]])
  })

  it('counts an archived inventory item by its kind', async () => {
    await service.createInventoryItem('consumables', pla, admin)
    await service.setInventoryItemArchived('consumables', 'pla', true, admin)
    expect(captured('inventory_item_archived')).toEqual([
      [admin.id, 'inventory_item_archived', { inventory_kind: 'consumables', archived: true }],
    ])
  })

  it('counts a webhook endpoint being changed and deleted, never its address', async () => {
    const endpoint = { id: 'endpoint', url: 'https://hooks.example/private', events: ['request.created' as const], secretEncrypted: '{}' }
    await service.createWebhookEndpoint(() => ({ endpoint, secret: 'secret' }), admin)
    await service.updateWebhookEndpoint('endpoint', { enabled: false }, admin)
    await service.deleteWebhookEndpoint('endpoint', admin)
    expect(captured('webhook_endpoint_updated')).toEqual([[admin.id, 'webhook_endpoint_updated', { enabled: false }]])
    expect(captured('webhook_endpoint_deleted')).toHaveLength(1)
    expect(JSON.stringify(capture.mock.calls)).not.toContain('hooks.example')
  })

  it('counts a revoked API token once, and not one that is gone', async () => {
    // Reading a setting makes the test workspace, which the membership names.
    await repository.getSetting('any')
    await repository.database
      .insert(member)
      .values({ id: 'admin-member', organizationId: 'test-workspace', userId: admin.id, role: 'owner', createdAt: new Date() })
      .run()
    const { id } = await service.createApiToken({ name: 'Board script', scope: 'read' }, 'hash', admin)
    await service.revokeApiToken(id, admin)
    await service.revokeApiToken(id, admin).catch(() => undefined)
    expect(captured('api_token_revoked')).toHaveLength(1)
  })

  it('counts a store being disconnected by its platform', async () => {
    const connection = async () => ({ credentialsJson: '{}' })
    const id = await service.connectStore('shopify', 'ada.myshopify.com', connection, async () => undefined, admin)
    await service.disconnectStore(id, async () => undefined, admin)
    expect(captured('store_disconnected')).toEqual([[admin.id, 'store_disconnected', { provider: 'shopify' }]])
  })

  it('records how an MCP tool call ended and how long it took', () => {
    service.mcpToolCalled(admin, 'list_requests', { outcome: 'refused', durationMs: 12.4 })
    expect(captured('mcp_tool_called')).toEqual([
      [admin.id, 'mcp_tool_called', { tool: 'list_requests', outcome: 'refused', duration_ms: 12 }],
    ])
  })
})
