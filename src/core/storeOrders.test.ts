import { describe, expect, it } from 'vitest'
import type { Consumable } from './consumables'
import { MAX_REQUEST_NAME_LENGTH, MAX_REQUEST_NOTES_LENGTH } from './request'
import { lineMaterial, lineRequest, shopifyShop, storeOrderUrl, storeShop, wooCommerceSite, type StoreOrderLine } from './storeOrders'

describe('shopifyShop', () => {
  it.each([
    ['my-shop', 'my-shop.myshopify.com'],
    ['My-Shop.myshopify.com', 'my-shop.myshopify.com'],
    ['https://my-shop.myshopify.com/admin', 'my-shop.myshopify.com'],
  ])('reads %s as %s', (input, shop) => {
    expect(shopifyShop(input)).toBe(shop)
  })

  it.each(['', 'shop.example.com', 'https://evil.com/.myshopify.com', 'a.b.myshopify.com', 'myshopify.com'])('refuses %j', (input) => {
    expect(shopifyShop(input)).toBeUndefined()
  })
})

describe('storeOrderUrl', () => {
  it('opens the order in the shop’s admin, with its ID kept to one path segment', () => {
    expect(storeOrderUrl('shopify', 'my-shop.myshopify.com', '820982911946154508')).toBe(
      'https://my-shop.myshopify.com/admin/orders/820982911946154508',
    )
    expect(storeOrderUrl('shopify', 'my-shop.myshopify.com', '../x?y')).toBe('https://my-shop.myshopify.com/admin/orders/..%2Fx%3Fy')
  })

  it('opens a WooCommerce order on the site’s order screen, under the folder WordPress runs in', () => {
    expect(storeOrderUrl('woocommerce', 'https://example.com/store', '727')).toBe(
      'https://example.com/store/wp-admin/post.php?post=727&action=edit',
    )
    expect(storeOrderUrl('woocommerce', 'https://shop.example.com', '7&x=1')).toBe(
      'https://shop.example.com/wp-admin/post.php?post=7%26x%3D1&action=edit',
    )
  })
})

describe('lineMaterial', () => {
  const red: Consumable = { id: 'red', kind: 'filament', name: 'PLA · Red', pricePerKg: 20, colour: { name: 'Crimson', hex: '#c00' } }
  const blue: Consumable = { id: 'blue', kind: 'filament', name: 'PETG Blue', pricePerKg: 20 }
  const grey: Consumable = { id: 'grey', kind: 'resin', name: 'Grey', pricePerLitre: 30, densityGramsPerMl: 1.1 }
  const retired: Consumable = { id: 'old', kind: 'filament', name: 'Retired', pricePerKg: 20, archived: true }
  const glue: Consumable = { id: 'glue', kind: 'supply', name: 'Glue', unit: 'item', price: 3 }
  const library = [red, blue, grey, retired, glue]
  const line = (...options: [string, string][]): Pick<StoreOrderLine, 'options'> => ({
    options: options.map(([name, value]) => ({ name, value })),
  })

  it.each([
    ['its full name', line(['', 'petg blue']), blue],
    ['the last part of its name', line(['', ' Red ']), red],
    ['its colour', line(['Colour', 'crimson']), red],
    ['a property named for it', line(['Material', 'Grey']), grey],
    ['the first option that names one', line(['', 'Large'], ['Filament', 'PETG Blue']), blue],
  ])('finds the material in use that a line names by %s', (_, options, material) => {
    expect(lineMaterial(options, library)?.id).toBe(material.id)
  })

  it.each<[string, Pick<StoreOrderLine, 'options'>]>([
    ['no options', {}],
    ['an option that names something else', line(['Size', 'Red'])],
    ['an archived material', line(['', 'Retired'])],
    ['a supply', line(['', 'Glue'])],
    ['two materials', line(['', 'twin'])],
  ])('picks nothing for %s', (_, options) => {
    const twins = [...library, { ...blue, id: 'blue-2', name: 'Twin' }, { ...grey, id: 'grey-2', name: 'Twin' }]
    expect(lineMaterial(options, twins)).toBeUndefined()
  })
})

describe('lineRequest', () => {
  const text = {
    order: (store: string, number: string) => `${store} order ${number}`,
    ordered: (quantity: number) => `${quantity} ordered`,
  }
  const url = 'https://my-shop.myshopify.com/admin/orders/1'

  it('names the product and variant, copies the quantity, links the order and notes what the buyer chose', () => {
    expect(
      lineRequest(
        'shopify',
        { number: '#1001' },
        {
          id: 'l',
          title: 'Dragon',
          variantTitle: 'Red / Large',
          quantity: 3,
          options: [
            { name: '', value: 'Red' },
            { name: 'Engraving', value: 'For Sam' },
          ],
        },
        url,
        text,
      ),
    ).toEqual({ name: 'Dragon — Red / Large', quantity: 3, notes: 'Shopify order #1001\nEngraving: For Sam', sourceUrl: url })
  })

  it('names a WooCommerce order by the platform’s name', () => {
    expect(lineRequest('woocommerce', { number: '#727' }, { id: 'l', title: 'Dragon', quantity: 1 }, url, text).notes).toBe(
      'WooCommerce order #727',
    )
  })

  it('asks for as many copies as a request holds and notes how many were ordered', () => {
    expect(lineRequest('shopify', { number: '#1' }, { id: 'l', title: 'Clip', quantity: 120 }, url, text)).toMatchObject({
      quantity: 50,
      notes: 'Shopify order #1\n120 ordered',
    })
  })

  it('keeps the name and notes within a request’s limits, and names an untitled line by its order', () => {
    const long = lineRequest(
      'shopify',
      { number: '#1' },
      { id: 'l', title: 'x'.repeat(300), quantity: 1, options: [{ name: 'Note', value: 'y'.repeat(3000) }] },
      url,
      text,
    )

    expect([long.name.length, long.notes.length]).toEqual([MAX_REQUEST_NAME_LENGTH, MAX_REQUEST_NOTES_LENGTH])
    expect(lineRequest('shopify', { number: '#7' }, { id: 'l', title: '  ', quantity: 1 }, url, text).name).toBe('Shopify order #7')
  })
})

describe('wooCommerceSite', () => {
  it.each([
    ['shop.example.com', 'https://shop.example.com'],
    ['HTTPS://Shop.Example.com/', 'https://shop.example.com'],
    ['https://example.com/store/', 'https://example.com/store'],
    ['https://example.com:8443/store', 'https://example.com:8443/store'],
    ['https://wordpress:8443', 'https://wordpress:8443'],
  ])('reads %s as %s', (input, site) => {
    expect(wooCommerceSite(input)).toBe(site)
  })

  it.each([
    '',
    'http://shop.example.com',
    'shop',
    'https://user:pass@shop.example.com',
    'https://shop.example.com/?a=1',
    'https://shop.example.com/#top',
    'ftp://shop.example.com',
  ])('refuses %j', (input) => {
    expect(wooCommerceSite(input)).toBeUndefined()
  })
})

describe('storeShop', () => {
  it('reads what someone typed the way its provider names a store', () => {
    expect([storeShop('shopify', 'my-shop'), storeShop('woocommerce', 'shop.example.com'), storeShop('woocommerce', 'my-shop')]).toEqual([
      'my-shop.myshopify.com',
      'https://shop.example.com',
      undefined,
    ])
  })
})
