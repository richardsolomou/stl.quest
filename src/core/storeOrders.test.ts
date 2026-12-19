import { describe, expect, it } from 'vitest'
import { shopifyShop, storeShop, wooCommerceSite } from './storeOrders'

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
