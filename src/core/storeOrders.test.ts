import { describe, expect, it } from 'vitest'
import { shopifyShop } from './storeOrders'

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
