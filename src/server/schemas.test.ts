import { describe, expect, it } from 'vitest'
import { MAX_EMAIL_TEMPLATE_PLACEHOLDERS } from '../core/email'
import { PINNED_GRAMS_PER_HOUR_LIMITS } from '../core/estimateCalibration'
import { DEFAULT_PRICE_CALCULATOR_SETTINGS } from '../core/priceCalculator'
import { MAX_BULK_CARDS } from '../core/request'
import { MAX_QUOTING_PROFILE_BYTES } from '../core/quotingPresets'
import { MAX_COVER_BYTES } from '../core/coverImage'
import { DEFAULT_REQUEST_FORM_SETTINGS, REQUEST_FORM_LIMITS } from '../core/requestForm'
import {
  archiveRequestsSchema,
  createWebhookEndpointSchema,
  updateWebhookEndpointSchema,
  publicQuoteSchema,
  publicSubmissionSchema,
  publicUploadSchema,
  requestFormSettingsSchema,
  deleteRequestsSchema,
  moveCopiesBatchSchema,
  updatePrintCopyTagsSchema,
  acceptInviteSchema,
  spoolmanIngestSchema,
  boardSettingsSchema,
  createConsumablesSchema,
  createLinkedRequestSchema,
  requestCoverSchema,
  createPrintGroupSchema,
  createInviteSchema,
  emailSenderSchema,
  emailTemplateSchema,
  moveCopiesSchema,
  notificationPreferenceSchema,
  priceCalculatorSettingsSchema,
  inventoryItemSchema,
  requestFiltersSchema,
  storageSettingsSchema,
  socialProviderSettingsSchema,
  updateRequestSchema,
  restockFromOrderSchema,
  recordPlateSchema,
  connectStoreSchema,
  linkStoreProductSchema,
} from './schemas'

describe('board settings schema', () => {
  it('accepts turning automatic archiving off', () => {
    expect(boardSettingsSchema.parse({ autoArchiveDays: null })).toEqual({ autoArchiveDays: null })
  })

  it.each([0, 1.5, 366])('rejects an automatic archive delay of %s days', (autoArchiveDays) => {
    expect(boardSettingsSchema.safeParse({ autoArchiveDays }).success).toBe(false)
  })

  it('rejects an update that changes nothing', () => {
    expect(boardSettingsSchema.safeParse({}).success).toBe(false)
  })

  it('accepts turning automatic printer assignment off on its own', () => {
    expect(boardSettingsSchema.parse({ manualPrinterAssignment: true })).toEqual({ manualPrinterAssignment: true })
  })
})

describe('create consumables schema', () => {
  const filament = (id: string) => ({ id, kind: 'filament', name: id, pricePerKg: 20 })

  it('accepts several filaments counted at one amount', () => {
    expect(createConsumablesSchema.safeParse({ items: [filament('a'), filament('b')], onHand: 1_000 }).success).toBe(true)
  })

  it('rejects two items with the same ID', () => {
    expect(createConsumablesSchema.safeParse({ items: [filament('a'), filament('a')] }).success).toBe(false)
  })

  it('rejects items of different kinds', () => {
    const ipa = { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 10 }
    expect(createConsumablesSchema.safeParse({ items: [filament('a'), ipa] }).success).toBe(false)
  })

  it('rejects an empty list', () => {
    expect(createConsumablesSchema.safeParse({ items: [] }).success).toBe(false)
  })
})

describe('restock from order schema', () => {
  const order = { vendor: 'bambu-lab', added: [], prices: [], restocks: [{ consumableId: 'grey', amount: 2_000 }] }

  it('accepts confirmed restock lines', () => {
    expect(restockFromOrderSchema.safeParse(order).success).toBe(true)
  })

  it('drops anything else sent with them, such as the email', () => {
    expect(restockFromOrderSchema.parse({ ...order, email: 'Order summary' })).not.toHaveProperty('email')
  })

  it('rejects a shop it has no parser for', () => {
    expect(restockFromOrderSchema.safeParse({ ...order, vendor: 'unknown' }).success).toBe(false)
  })

  it('rejects two restocks of one consumable', () => {
    expect(restockFromOrderSchema.safeParse({ ...order, restocks: [...order.restocks, ...order.restocks] }).success).toBe(false)
  })

  it('rejects an addition that is not a filament', () => {
    const ipa = { id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 10 }
    expect(restockFromOrderSchema.safeParse({ ...order, added: [ipa] }).success).toBe(false)
  })

  it('accepts a catalogue resin added from a Formlabs order', () => {
    const resin = { id: 'grey', kind: 'resin', name: 'Formlabs Grey V5', pricePerLitre: 119.79, densityGramsPerMl: 1.11 }
    expect(restockFromOrderSchema.safeParse({ ...order, vendor: 'formlabs', added: [resin] }).success).toBe(true)
  })

  it('rejects an order with nothing to restock', () => {
    expect(restockFromOrderSchema.safeParse({ ...order, restocks: [] }).success).toBe(false)
  })
})

describe('server input schemas', () => {
  const printer = (item: unknown) => inventoryItemSchema.safeParse({ inventory: 'printers', item })
  it('rejects unknown notification kinds', () => {
    expect(notificationPreferenceSchema.safeParse({ kind: 'webhook', enabled: true }).success).toBe(false)
  })

  it('normalizes invite identity fields', () => {
    expect(createInviteSchema.parse({ role: 'requester', email: ' PERSON@EXAMPLE.COM ' })).toEqual({
      role: 'requester',
      email: 'person@example.com',
    })
    expect(
      acceptInviteSchema.parse({
        token: 'invite-token',
        name: '  Ada  ',
        email: 'ADA@EXAMPLE.COM',
        password: 'password1234',
      }),
    ).toEqual({
      token: 'invite-token',
      name: 'Ada',
      email: 'ada@example.com',
      password: 'password1234',
    })
    expect(() => acceptInviteSchema.parse({ token: 'invite-token', name: 'Ada', email: 'ada@example.com', password: '1234567' })).toThrow()
  })

  it('validates and normalizes storage settings', () => {
    expect(storageSettingsSchema.parse({ adapter: 'local', root: '  /prints  ' })).toEqual({ adapter: 'local', root: '/prints' })
    expect(storageSettingsSchema.parse({ adapter: 'dropbox', root: '  STL Quest/models  ' })).toEqual({
      adapter: 'dropbox',
      root: 'STL Quest/models',
    })
    expect(
      storageSettingsSchema.parse({
        adapter: 'webdav',
        endpoint: 'https://storage.example.com/dav',
        root: '  stlquest  ',
        username: ' user ',
        password: 'secret',
      }),
    ).toEqual({ adapter: 'webdav', endpoint: 'https://storage.example.com/dav', root: 'stlquest', username: 'user', password: 'secret' })
    expect(() => storageSettingsSchema.parse({ adapter: 'local', root: 'relative' })).toThrow()
    expect(() =>
      storageSettingsSchema.parse({
        adapter: 's3',
        endpoint: 'file:///tmp',
        region: 'us-east-1',
        bucket: 'models',
        accessKeyId: 'key',
        secretAccessKey: 'secret',
        forcePathStyle: false,
      }),
    ).toThrow()
  })

  it('rejects malformed request updates', () => {
    expect(() => updateRequestSchema.parse({ id: 'request', quantity: 0 })).toThrow()
    expect(() => updateRequestSchema.parse({ id: 'request', sourceUrl: 'javascript:alert(1)' })).toThrow()
    expect(updateRequestSchema.parse({ id: 'request', sourceUrl: '' })).toEqual({ id: 'request', sourceUrl: '' })
    expect(updateRequestSchema.parse({ id: 'request', requestedPrintType: 'filament', printerId: null })).toEqual({
      id: 'request',
      requestedPrintType: 'filament',
      printerId: null,
    })
    expect(updateRequestSchema.parse({ id: 'request', requestedPrintType: 'resin', printerId: 'printer' })).toEqual({
      id: 'request',
      requestedPrintType: 'resin',
      printerId: 'printer',
    })
    expect(updateRequestSchema.parse({ id: 'request', materialId: 'material' })).toEqual({ id: 'request', materialId: 'material' })
    expect(updateRequestSchema.parse({ id: 'request', materialId: null })).toEqual({ id: 'request', materialId: null })
    expect(() => updateRequestSchema.parse({ id: 'request', materialId: '' })).toThrow()
  })

  it('validates and normalizes linked requests', () => {
    expect(
      createLinkedRequestSchema.parse({
        name: '  Cable organizer  ',
        quantity: 2,
        notes: '  Black PLA  ',
        sourceUrl: '  https://makerworld.com/models/cable-organizer  ',
        requestedPrintType: 'filament',
      }),
    ).toEqual({
      name: 'Cable organizer',
      quantity: 2,
      notes: 'Black PLA',
      sourceUrl: 'https://makerworld.com/models/cable-organizer',
      requestedPrintType: 'filament',
    })
    expect(() =>
      createLinkedRequestSchema.parse({
        name: 'Cable organizer',
        quantity: 1,
        sourceUrl: 'javascript:alert(1)',
        requestedPrintType: 'filament',
      }),
    ).toThrow()
  })

  it('accepts a cover image supplied with a linked print', () => {
    const cover = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')

    expect(
      createLinkedRequestSchema.parse({
        name: 'Dragon',
        quantity: 1,
        sourceUrl: 'https://cults3d.com/x',
        requestedPrintType: 'resin',
        cover,
      }),
    ).toMatchObject({ cover })
  })

  it('accepts a cover image at the size limit', () => {
    const image = Buffer.alloc(MAX_COVER_BYTES).toString('base64')

    expect(requestCoverSchema.safeParse({ id: 'print', image }).success).toBe(true)
  })

  it('refuses a cover image over the size limit before decoding it', () => {
    const image = Buffer.alloc(MAX_COVER_BYTES + 3).toString('base64')

    expect(requestCoverSchema.safeParse({ id: 'print', image }).success).toBe(false)
  })

  it('refuses a cover that is not base64', () => {
    expect(requestCoverSchema.safeParse({ id: 'print', image: '<svg/>' }).success).toBe(false)
  })

  it('accepts the business rates', () => {
    expect(priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, electricityCountryCode: 'CY' })).toMatchObject({
      electricityCountryCode: 'CY',
    })
  })

  it('rejects a markup above its maximum', () => {
    expect(() => priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, markupPercent: 2_001 })).toThrow()
  })

  it('rejects a supports and waste allowance above 200%', () => {
    expect(() =>
      priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, supportsAndWastePercent: { resin: 201, filament: 10 } }),
    ).toThrow()
  })

  it('rejects a negative resin amount per part', () => {
    expect(() => priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, resinPerPartMl: -1 })).toThrow()
  })

  it('rejects part of a filament wall', () => {
    expect(() => priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, filamentWalls: 2.5 })).toThrow()
  })

  it('rejects filament infill above 100%', () => {
    expect(() => priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, filamentInfillPercent: 101 })).toThrow()
  })

  it('rejects an unknown currency', () => {
    expect(() => priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, currency: 'XYZ' })).toThrow()
  })

  it('drops the material and equipment costs older settings stored', () => {
    expect(priceCalculatorSettingsSchema.parse({ ...DEFAULT_PRICE_CALCULATOR_SETTINGS, resinPricePerLitre: 70, printerCosts: {} })).toEqual(
      DEFAULT_PRICE_CALCULATOR_SETTINGS,
    )
  })

  it('validates board filters and cross-field ranges', () => {
    expect(requestFiltersSchema.parse({ query: '  orange gear  ', minQuantity: 2, sort: 'name-asc' })).toEqual({
      query: 'orange gear',
      minQuantity: 2,
      sort: 'name-asc',
    })
    expect(() => requestFiltersSchema.parse({ minQuantity: 5, maxQuantity: 2 })).toThrow()
    expect(() => requestFiltersSchema.parse({ minEstimatedMaterial: 80, maxEstimatedMaterial: 10 })).toThrow()
    expect(() => requestFiltersSchema.parse({ createdAfter: 20, createdBefore: 10 })).toThrow()
    expect(requestFiltersSchema.parse({ printType: 'filament', printerId: null })).toEqual({ printType: 'filament', printerId: null })
  })

  it('shares board identifiers and print-group name constraints', () => {
    expect(moveCopiesSchema.parse({ id: 'request', from: 'todo', to: 'done', count: 1 })).toEqual({
      id: 'request',
      from: 'todo',
      to: 'done',
      count: 1,
    })
    expect(createPrintGroupSchema.parse({ name: '  Batch  ', status: 'todo', items: [] })).toEqual({
      name: 'Batch',
      status: 'todo',
      items: [],
    })
    expect(() => createPrintGroupSchema.parse({ name: ' ', status: 'todo', items: [] })).toThrow()
  })

  it('accepts explicit resin and filament printer profiles', () => {
    const resin = {
      id: 'resin',
      presetId: 'resin-elegoo-mars-2',
      name: 'Resin',
      printType: 'resin',
      widthMm: 100,
      depthMm: 60,
      heightMm: 150,
      spacingMm: 2,
      supportMarginMm: 2,
      adhesionMarginMm: 1,
      heightAllowanceMm: 4,
      maxHeightDifferenceMm: 20,
    }
    const filament = {
      id: 'filament',
      name: 'Filament',
      printType: 'filament',
      widthMm: 220,
      depthMm: 220,
      heightMm: 250,
      spacingMm: 3,
      brimMarginMm: 2,
      filamentDiameterMm: 1.75,
      materialDensityGPerCm3: 1.24,
    }

    expect([printer(resin).data?.item, printer(filament).data?.item]).toMatchObject([
      { id: 'resin', presetId: 'resin-elegoo-mars-2', widthMm: 100, depthMm: 60, heightMm: 150, printType: 'resin' },
      { id: 'filament', widthMm: 220, depthMm: 220, heightMm: 250, printType: 'filament' },
    ])
  })

  it('keeps a printer purchase price, lifespan, and add-on modules', () => {
    const rs = {
      id: 'rs',
      name: 'Reflex RS',
      printType: 'resin',
      purchasePrice: 2500,
      lifespanHours: 10_000,
      addOnPresetIds: ['accessory-heygears-pulsing-release-module'],
    }
    expect(printer(rs).data?.item).toMatchObject(rs)
  })

  it('keeps a printer’s purchase date', () => {
    expect(printer({ id: 'rs', name: 'Reflex RS', printType: 'resin', purchasedOn: '2025-03-14' }).data?.item).toMatchObject({
      purchasedOn: '2025-03-14',
    })
  })

  it('rejects a purchase date that is not a calendar day', () => {
    expect(printer({ id: 'rs', name: 'Reflex RS', printType: 'resin', purchasedOn: '2025-02-30' }).success).toBe(false)
  })

  it('rejects a printer purchase date in the future', () => {
    expect(printer({ id: 'rs', name: 'Reflex RS', printType: 'resin', purchasedOn: '2099-01-01' }).success).toBe(false)
  })

  it('rejects a wash station as a printer add-on', () => {
    expect(
      printer({ id: 'rs', name: 'Reflex RS', printType: 'resin', addOnPresetIds: ['postprocess-formlabs-form-wash-v2'] }).success,
    ).toBe(false)
  })

  it('rejects the same add-on twice', () => {
    const addOn = 'accessory-heygears-pulsing-release-module'
    expect(printer({ id: 'rs', name: 'Reflex RS', printType: 'resin', addOnPresetIds: [addOn, addOn] }).success).toBe(false)
  })

  it('takes a pinned print rate only inside what an operator may set', () => {
    const pinned = (pinnedGramsPerHour: number) => printer({ id: 'x1', name: 'X1C', printType: 'filament', pinnedGramsPerHour })
    expect(pinned(PINNED_GRAMS_PER_HOUR_LIMITS.min).data?.item).toMatchObject({ pinnedGramsPerHour: PINNED_GRAMS_PER_HOUR_LIMITS.min })
    expect(pinned(PINNED_GRAMS_PER_HOUR_LIMITS.max).success).toBe(true)
    expect(pinned(PINNED_GRAMS_PER_HOUR_LIMITS.min - 0.5).success).toBe(false)
    expect(pinned(PINNED_GRAMS_PER_HOUR_LIMITS.max + 1).success).toBe(false)
  })
})

describe('email sender schema', () => {
  it('accepts an empty sender to restore the server default', () => {
    expect(emailSenderSchema.safeParse({ name: '', replyTo: '' }).success).toBe(true)
  })

  it('normalizes the reply-to address', () => {
    expect(emailSenderSchema.parse({ name: 'Atelier', replyTo: 'Shop@Example.com' }).replyTo).toBe('shop@example.com')
  })

  it('rejects a sender name that would split the From header', () => {
    expect(emailSenderSchema.safeParse({ name: 'Atelier\nBcc: x@example.com', replyTo: '' }).success).toBe(false)
  })

  it('rejects a reply-to that is not an email address', () => {
    expect(emailSenderSchema.safeParse({ name: '', replyTo: 'not-an-email' }).success).toBe(false)
  })
})

describe('email template schema', () => {
  it('accepts a template for a known email', () => {
    expect(emailTemplateSchema.safeParse({ kind: 'invite', template: { subject: 'Hi', html: '<p>{{link}}</p>' } }).success).toBe(true)
  })

  it('accepts clearing a template', () => {
    expect(emailTemplateSchema.safeParse({ kind: 'print-ready', template: null }).success).toBe(true)
  })

  it('rejects an unknown email', () => {
    expect(emailTemplateSchema.safeParse({ kind: 'password-reset', template: null }).success).toBe(false)
  })

  it('rejects an empty body', () => {
    expect(emailTemplateSchema.safeParse({ kind: 'invite', template: { subject: 'Hi', html: '  ' } }).success).toBe(false)
  })

  it('accepts a template at the placeholder limit', () => {
    const html = '{{link}}'.repeat(MAX_EMAIL_TEMPLATE_PLACEHOLDERS - 1)
    expect(emailTemplateSchema.safeParse({ kind: 'invite', template: { subject: '{{workspace}}', html } }).success).toBe(true)
  })

  it('rejects a template over the placeholder limit', () => {
    const html = '{{link}}'.repeat(MAX_EMAIL_TEMPLATE_PLACEHOLDERS)
    expect(emailTemplateSchema.safeParse({ kind: 'invite', template: { subject: '{{workspace}}', html } }).success).toBe(false)
  })
})

describe('OIDC account creation settings', () => {
  it.each([true, false])('accepts account creation set to %s', (allowSignup) => {
    expect(
      socialProviderSettingsSchema.parse({
        provider: 'oidc',
        clientId: 'id',
        clientSecret: '',
        issuer: 'https://id.example.com',
        scopes: 'openid email',
        name: 'SSO',
        allowSignup,
      }),
    ).toMatchObject({ allowSignup })
  })

  it('reads Apple’s team and key identifiers as Apple shows them, and refuses anything else', () => {
    const apple = (teamId: string, keyId: string) =>
      socialProviderSettingsSchema.safeParse({ provider: 'apple', clientId: 'quest.stl.web', clientSecret: '', teamId, keyId })

    expect(apple(' abcde12345 ', 'FGHIJ67890').data).toMatchObject({ teamId: 'ABCDE12345', keyId: 'FGHIJ67890' })
    expect(apple('ABCDE1234', 'FGHIJ67890').success).toBe(false)
    expect(apple('ABCDE12345', 'FGHIJ-6789').success).toBe(false)
  })
})

describe('consumables schema', () => {
  const consumable = (item: unknown) => inventoryItemSchema.safeParse({ inventory: 'consumables', item })
  const tank = { id: 'tank', kind: 'part', name: 'Resin tank', printType: 'resin', price: 60, lifespan: 200, lifespanUnit: 'plates' }

  it('accepts resins, filaments, and wear parts', () => {
    expect(
      [
        { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 50, densityGramsPerMl: 1.1 },
        { id: 'pla', kind: 'filament', name: 'PLA', pricePerKg: 20 },
        tank,
      ].every((item) => consumable(item).success),
    ).toBe(true)
  })

  it('rejects a wear part that never wears out', () => {
    expect(consumable({ ...tank, lifespan: 0 }).success).toBe(false)
  })

  it('rejects a consumable without a name', () => {
    expect(consumable({ ...tank, name: ' ' }).success).toBe(false)
  })

  it('keeps the printer model a wear part belongs to', () => {
    expect(consumable({ ...tank, printerPresetId: 'resin-formlabs-form-4' }).data?.item).toMatchObject({
      printerPresetId: 'resin-formlabs-form-4',
    })
  })

  it('keeps the custom printer a wear part belongs to', () => {
    expect(consumable({ ...tank, printerId: 'printer-1' }).data?.item).toMatchObject({
      printerId: 'printer-1',
    })
  })

  it('accepts a supply priced by the litre', () => {
    expect(consumable({ id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 8 }).success).toBe(true)
  })

  it('keeps the catalogue supply a supply was added from', () => {
    expect(
      consumable({ id: 'ipa', kind: 'supply', name: 'IPA', unit: 'ml', price: 8, supplyPresetId: 'supply-isopropyl-alcohol' }).data?.item,
    ).toMatchObject({ supplyPresetId: 'supply-isopropyl-alcohol' })
  })

  it('rejects a supply without a unit', () => {
    expect(consumable({ id: 'ipa', kind: 'supply', name: 'IPA', price: 8 }).success).toBe(false)
  })

  it('keeps a minimum stock', () => {
    expect(consumable({ ...tank, minimumStock: 2 }).data?.item).toMatchObject({ minimumStock: 2 })
  })

  it('rejects a negative minimum stock', () => {
    expect(consumable({ ...tank, minimumStock: -1 }).success).toBe(false)
  })

  it('drops a stored list of printer models from a wear part', () => {
    expect(consumable({ ...tank, printerPresetIds: ['resin-formlabs-form-4'] }).data?.item).not.toHaveProperty('printerPresetIds')
  })
})

describe('quoting preset schema', () => {
  const preset = (item: unknown) => inventoryItemSchema.safeParse({ inventory: 'quotingPresets', item })
  const pla = {
    id: 'pla',
    name: 'MK4 PLA',
    engine: 'orcaslicer',
    printerId: 'mk4',
    digest: 'forged',
    profiles: { machine: '{ "b": 1, "a": { "d": 2, "c": 3 } }', process: '{}', filament: '{"filament_type":["PLA"]}' },
  }

  it('stores each profile as canonical JSON and drops the caller’s digest', () => {
    expect(preset(pla).data?.item).toEqual({
      ...pla,
      digest: '',
      profiles: { machine: '{"a":{"c":3,"d":2},"b":1}', process: '{}', filament: '{"filament_type":["PLA"]}' },
    })
  })

  it('refuses a profile that is not a JSON object, an engine it does not know, or a profile over the size limit', () => {
    const large = JSON.stringify({ notes: 'x'.repeat(MAX_QUOTING_PROFILE_BYTES) })

    expect([
      preset({ ...pla, profiles: { ...pla.profiles, process: '[1, 2]' } }).success,
      preset({ ...pla, profiles: { ...pla.profiles, filament: 'not json' } }).success,
      preset({ ...pla, engine: 'other' }).success,
      preset({ ...pla, profiles: { ...pla.profiles, machine: large } }).success,
      preset({ ...pla, name: ' ' }).success,
    ]).toEqual([false, false, false, false, false])
  })
})

describe('equipment schema', () => {
  const equipment = (item: unknown) => inventoryItemSchema.safeParse({ inventory: 'equipment', item })
  const wash = {
    id: 'wash',
    name: 'Form Wash',
    kind: 'wash',
    stage: 'finishing',
    printType: 'resin',
    powerWatts: 50,
    minutesPerUse: 10,
    supplies: [{ consumableId: 'ipa', amountPerUse: 1 }],
  }

  it('accepts a wash station with a supply', () => {
    expect(equipment(wash).success).toBe(true)
  })

  it('keeps a purchase date', () => {
    expect(equipment({ ...wash, purchasedOn: '2024-06-01' }).data?.item).toMatchObject({ purchasedOn: '2024-06-01' })
  })

  it('rejects an equipment purchase date in the future', () => {
    expect(equipment({ ...wash, purchasedOn: '2099-01-01' }).success).toBe(false)
  })

  it('keeps a supply whose consumable it cannot check', () => {
    expect(equipment(wash).data?.item).toMatchObject({ supplies: [{ consumableId: 'ipa', amountPerUse: 1 }] })
  })

  it('rejects the same supply listed twice', () => {
    expect(equipment({ ...wash, supplies: [...wash.supplies, ...wash.supplies] }).success).toBe(false)
  })

  it('rejects a supply used up in no amount', () => {
    expect(equipment({ ...wash, supplies: [{ consumableId: 'ipa', amountPerUse: 0 }] }).success).toBe(false)
  })

  it('rejects an unknown workflow stage', () => {
    expect(equipment({ ...wash, stage: 'printing' }).success).toBe(false)
  })

  it('rejects equipment without a name', () => {
    expect(equipment({ ...wash, name: ' ' }).success).toBe(false)
  })
})

describe('bulk board actions', () => {
  const cards = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `request-${index}`, status: 'queue', count: 1 }))
  const bulk = {
    archive: (count: number) => archiveRequestsSchema.safeParse({ ids: cards(count).map(({ id }) => id) }),
    delete: (count: number) => deleteRequestsSchema.safeParse({ deletions: cards(count) }),
    move: (count: number) =>
      moveCopiesBatchSchema.safeParse({ moves: cards(count).map(({ id }) => ({ id, from: 'queue', to: 'printing', count: 1 })) }),
    tag: (count: number) =>
      updatePrintCopyTagsSchema.safeParse({
        addTagIds: [],
        removeTagIds: [],
        items: cards(count).map(({ id }) => ({ requestId: id, status: 'queue', count: 1 })),
      }),
  }

  it.each(Object.entries(bulk))('takes a whole selection up to the limit to %s', (_, parse) => {
    expect(parse(MAX_BULK_CARDS).success).toBe(true)
  })

  it.each(Object.entries(bulk))('refuses more than the limit to %s', (_, parse) => {
    expect(parse(MAX_BULK_CARDS + 1).success).toBe(false)
  })
})

describe('Spoolman ingest schema', () => {
  const spool = {
    id: 4,
    remaining_weight: 812.5,
    used_weight: 187.5,
    archived: false,
    filament: {
      id: 2,
      name: 'Matte Charcoal',
      material: 'PLA',
      color_hex: '000000',
      external_id: 'bambulab_pla_mattecharcoal_1000_175_n',
      vendor: { id: 1, name: 'Bambu Lab' },
    },
  }

  it('reads every spool as a replacement', () => {
    expect(spoolmanIngestSchema.parse({ spools: [spool] })).toEqual({
      replace: [
        {
          id: 4,
          filamentId: 2,
          filamentName: 'Matte Charcoal',
          vendor: 'Bambu Lab',
          material: 'PLA',
          colourHex: '#000000',
          externalId: 'bambulab_pla_mattecharcoal_1000_175_n',
          remainingGrams: 812.5,
          archived: false,
        },
      ],
    })
  })

  it('reads a Spoolman websocket event for one spool', () => {
    expect(spoolmanIngestSchema.parse({ type: 'updated', resource: 'spool', date: '2026-11-22T08:00:00Z', payload: spool })).toMatchObject({
      upsert: { id: 4 },
    })
  })

  it('reads a deleted spool event as a removal', () => {
    expect(spoolmanIngestSchema.parse({ type: 'deleted', resource: 'spool', payload: spool })).toEqual({ remove: 4 })
  })

  it('takes a spool Spoolman sent without a weight or colour', () => {
    expect(spoolmanIngestSchema.parse({ spools: [{ id: 5, filament: { id: 3 } }] })).toEqual({
      replace: [{ id: 5, filamentId: 3, archived: false }],
    })
  })

  it('rejects a colour that is not hex', () => {
    expect(spoolmanIngestSchema.safeParse({ spools: [{ ...spool, filament: { ...spool.filament, color_hex: 'black' } }] }).success).toBe(
      false,
    )
  })

  it('rejects the same spool sent twice', () => {
    expect(spoolmanIngestSchema.safeParse({ spools: [spool, spool] }).success).toBe(false)
  })

  it('rejects events for other resources', () => {
    expect(spoolmanIngestSchema.safeParse({ type: 'updated', resource: 'vendor', payload: { id: 1 } }).success).toBe(false)
  })
})

describe('record plate schema', () => {
  const record = (seconds?: unknown) =>
    recordPlateSchema.safeParse({
      plateId: 'plate',
      minutes: 90,
      materials: [{ consumableId: 'pla' }],
      objects: [{ requestId: 'hull', amounts: [12], ...(seconds !== undefined && { seconds }) }],
      overhead: [1],
    })

  it('accepts an object’s estimated time', () => {
    expect(record(3600)).toMatchObject({ success: true, data: { objects: [{ seconds: 3600 }] } })
  })

  it('accepts an object without a time', () => {
    expect(record().success).toBe(true)
  })

  it('rejects a negative time', () => {
    expect(record(-1).success).toBe(false)
  })

  it('rejects a time that is not finite', () => {
    expect([record(Number.POSITIVE_INFINITY).success, record(Number.NaN).success]).toEqual([false, false])
  })
})

describe('online store schemas', () => {
  const connectionId = '6f1d3c1e-58a4-4f40-9f55-6a1d1c0a7b01'
  const credentials = { provider: 'shopify', shop: ' my-shop ', clientId: ' client ', clientSecret: ' secret ' }

  it('trims what someone types to connect a store, the access token optional', () => {
    expect(connectStoreSchema.parse(credentials)).toEqual({
      provider: 'shopify',
      shop: 'my-shop',
      clientId: 'client',
      clientSecret: 'secret',
    })
  })

  it('refuses a store without its client secret, or of a provider it does not know', () => {
    expect([
      connectStoreSchema.safeParse({ ...credentials, clientSecret: '  ' }).success,
      connectStoreSchema.safeParse({ ...credentials, provider: 'elsewhere' }).success,
    ]).toEqual([false, false])
  })

  it('reads a WooCommerce store by its REST API key, and only the fields of its own provider', () => {
    const woo = { provider: 'woocommerce', shop: ' https://shop.example.com ', consumerKey: 'ck_key', consumerSecret: 'cs_secret' }

    expect({
      parsed: connectStoreSchema.parse(woo),
      withoutSecret: connectStoreSchema.safeParse({ ...woo, consumerSecret: '' }).success,
      withShopifyKeys: connectStoreSchema.safeParse({ ...credentials, provider: 'woocommerce' }).success,
    }).toEqual({
      parsed: { provider: 'woocommerce', shop: 'https://shop.example.com', consumerKey: 'ck_key', consumerSecret: 'cs_secret' },
      withoutSecret: false,
      withShopifyKeys: false,
    })
  })

  it('keeps the model and material of a product, printed or not', () => {
    const printed = { productId: 'dragon', printed: true, modelRequestId: 'model', consumableId: 'red' }
    expect([
      linkStoreProductSchema.parse({ connectionId, link: printed }).link,
      linkStoreProductSchema.parse({ connectionId, link: { ...printed, printed: false } }).link,
    ]).toEqual([printed, { ...printed, printed: false }])
  })

  it('refuses a link for a connection that is not a UUID, or without whether it prints', () => {
    expect([
      linkStoreProductSchema.safeParse({ connectionId: 'store', link: { productId: 'dragon', printed: false } }).success,
      linkStoreProductSchema.safeParse({ connectionId, link: { productId: 'dragon' } }).success,
    ]).toEqual([false, false])
  })
})

describe('public request form schemas', () => {
  const uploadId = '6f1c9a52-8b0e-4f4d-9a57-3c1e0d2b7a11'

  it('takes request form settings within their limits, trimming the note', () => {
    expect(requestFormSettingsSchema.parse({ ...DEFAULT_REQUEST_FORM_SETTINGS, priceNote: '  Excludes shipping  ' }).priceNote).toBe(
      'Excludes shipping',
    )
    expect(requestFormSettingsSchema.safeParse({ ...DEFAULT_REQUEST_FORM_SETTINGS, minimumOrderPrice: -1 }).success).toBe(false)
    expect(
      requestFormSettingsSchema.safeParse({
        ...DEFAULT_REQUEST_FORM_SETTINGS,
        priceRoundingStep: REQUEST_FORM_LIMITS.priceRoundingStep.max + 1,
      }).success,
    ).toBe(false)
    expect(
      requestFormSettingsSchema.safeParse({
        ...DEFAULT_REQUEST_FORM_SETTINGS,
        priceNote: 'x'.repeat(REQUEST_FORM_LIMITS.priceNoteLength + 1),
      }).success,
    ).toBe(false)
  })

  it('takes request form settings without the embed fields, as a tab opened before they existed saves', () => {
    const { accentColor: _, embedOrigins: __, ...earlier } = DEFAULT_REQUEST_FORM_SETTINGS
    const parsed = requestFormSettingsSchema.parse(earlier)
    expect(['accentColor' in parsed, 'embedOrigins' in parsed]).toEqual([false, false])
    expect(requestFormSettingsSchema.safeParse({ ...DEFAULT_REQUEST_FORM_SETTINGS, embedOrigins: ['https://*'] }).success).toBe(false)
    expect(requestFormSettingsSchema.safeParse({ ...DEFAULT_REQUEST_FORM_SETTINGS, accentColor: 'red' }).success).toBe(false)
  })

  it('caps the daily submissions an admin can allow', () => {
    const { max } = REQUEST_FORM_LIMITS.dailySubmissionLimit
    expect(requestFormSettingsSchema.safeParse({ ...DEFAULT_REQUEST_FORM_SETTINGS, dailySubmissionLimit: max }).success).toBe(true)
    expect(requestFormSettingsSchema.safeParse({ ...DEFAULT_REQUEST_FORM_SETTINGS, dailySubmissionLimit: max + 1 }).success).toBe(false)
  })

  it('keeps the honeypot field of a submission, so the server sees what a bot typed into it', () => {
    const submission = {
      model: { sourceUrl: 'https://models.example/hook' },
      printType: 'filament',
      quantity: 1,
      contact: { name: 'Ada', email: 'ada@example.com' },
      website: 'https://spam.example',
    }
    expect(publicSubmissionSchema.parse(submission).website).toBe('https://spam.example')
  })

  it('takes a quote for an upload id, a print type, and a whole quantity within the request limits', () => {
    expect(publicQuoteSchema.safeParse({ uploadId, printType: 'resin', quantity: 2 }).success).toBe(true)
    expect(publicQuoteSchema.safeParse({ uploadId: 'bracket.stl', printType: 'resin', quantity: 2 }).success).toBe(false)
    expect(publicQuoteSchema.safeParse({ uploadId, printType: 'laser', quantity: 2 }).success).toBe(false)
    expect(publicQuoteSchema.safeParse({ uploadId, printType: 'resin', quantity: 0 }).success).toBe(false)
    expect(publicQuoteSchema.safeParse({ uploadId, printType: 'resin', quantity: 1.5 }).success).toBe(false)
    expect(publicUploadSchema.safeParse({ uploadId: '../etc/passwd' }).success).toBe(false)
  })
})

describe('webhook endpoint schemas', () => {
  it('takes a URL and at least one known event for a new endpoint', () => {
    expect(createWebhookEndpointSchema.parse({ url: ' https://hooks.example.com/stl ', events: ['request.created'] }).url).toBe(
      'https://hooks.example.com/stl',
    )
    expect(createWebhookEndpointSchema.safeParse({ url: 'https://hooks.example.com/stl', events: [] }).success).toBe(false)
    expect(createWebhookEndpointSchema.safeParse({ url: 'https://hooks.example.com/stl', events: ['webhook.test'] }).success).toBe(false)
    expect(createWebhookEndpointSchema.safeParse({ url: ' ', events: ['request.created'] }).success).toBe(false)
  })

  it('changes only the events and the switch of an endpoint, never its URL', () => {
    expect(updateWebhookEndpointSchema.parse({ id: 'endpoint-1', url: 'https://elsewhere.example.com', enabled: false })).toEqual({
      id: 'endpoint-1',
      enabled: false,
    })
    expect(updateWebhookEndpointSchema.safeParse({ id: 'endpoint-1', events: [] }).success).toBe(false)
  })
})
