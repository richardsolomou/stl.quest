import type { Stripe } from 'stripe'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  billingAvailable,
  checkoutSessionParams,
  STRIPE_PREVIEW_PR_METADATA_KEY,
  stripeBillingPlugin,
  stripePlanDefinitions,
  subscriptionTelemetry,
} from './billing'

afterEach(() => vi.unstubAllEnvs())

describe('hosted billing', () => {
  it('stays disabled outside hosted deployments', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_secret')
    expect(billingAvailable()).toBe(false)
  })

  it('rejects partial Stripe configuration', () => {
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_secret')
    expect(() => billingAvailable()).toThrow('Stripe billing requires')
  })

  it('enables the Better Auth plugin when every required value is configured', () => {
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_secret')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_secret')
    vi.stubEnv('STRIPE_SUPPORTER_PRICE_ID', 'price_supporter')
    vi.stubEnv('STRIPE_PRO_PRICE_ID', 'price_pro')

    expect(billingAvailable()).toBe(true)
    const plugin = stripeBillingPlugin()
    expect(plugin?.id).toBe('stripe')
    expect((plugin?.options as { createCustomerOnSignUp?: boolean } | undefined)?.createCustomerOnSignUp).toBe(false)
  })

  it('tags customers created by a pull request preview', async () => {
    vi.stubEnv('STLQUEST_HOSTED', 'true')
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_secret')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_secret')
    vi.stubEnv('STRIPE_SUPPORTER_PRICE_ID', 'price_supporter')
    vi.stubEnv('STRIPE_PRO_PRICE_ID', 'price_pro')
    vi.stubEnv('STRIPE_PREVIEW_PR_NUMBER', '180')

    const options = stripeBillingPlugin()?.options as {
      createCustomerOnSignUp?: boolean
      getCustomerCreateParams?: () => Promise<{ metadata: Record<string, string> }>
    }
    expect(options.createCustomerOnSignUp).toBe(true)
    expect(await options.getCustomerCreateParams?.()).toEqual({ metadata: { [STRIPE_PREVIEW_PR_METADATA_KEY]: '180' } })
  })

  it('maps Stripe prices to the storage plan catalog', () => {
    expect(stripePlanDefinitions({ supporterPriceId: 'price_supporter', proPriceId: 'price_pro' })).toEqual([
      { name: 'supporter', priceId: 'price_supporter', limits: { storageBytes: 25_000_000_000 } },
      { name: 'pro', priceId: 'price_pro', limits: { storageBytes: 100_000_000_000 } },
    ])
  })

  it('enables Managed Payments for every Checkout session', () => {
    expect(checkoutSessionParams().params.managed_payments).toEqual({ enabled: true })
  })

  it('offers a promotion code field on every Checkout session', () => {
    expect(checkoutSessionParams().params.allow_promotion_codes).toBe(true)
  })

  it('does not collect a payment method when a promotion makes Checkout free', () => {
    expect(checkoutSessionParams().params.payment_method_collection).toBe('if_required')
  })
})

describe('subscription telemetry', () => {
  const plans = stripePlanDefinitions({ supporterPriceId: 'price_supporter', proPriceId: 'price_pro' })
  const capture = vi.fn()
  const counted = subscriptionTelemetry(capture, plans)
  const items = (id: string) => ({ data: [{ price: { id } }] })

  const update = async (previous: object, current: object = {}, plan = 'pro') => {
    capture.mockClear()
    const stripeSubscription = { id: 'sub_private', status: 'active', cancel_at_period_end: false, cancel_at: null, ...current }
    await counted.onSubscriptionUpdate({
      event: { data: { object: stripeSubscription, previous_attributes: previous } } as unknown as Stripe.Event,
      stripeSubscription: stripeSubscription as unknown as Stripe.Subscription,
      subscription: { id: 'row', plan, referenceId: 'person', status: stripeSubscription.status } as never,
    })
    return capture.mock.calls as unknown[][]
  }

  it('counts a started subscription as its account, without a Stripe ID', async () => {
    capture.mockClear()
    await counted.onSubscriptionComplete({
      event: {} as Stripe.Event,
      stripeSubscription: { id: 'sub_private' } as Stripe.Subscription,
      subscription: { id: 'row', plan: 'pro', referenceId: 'person', status: 'active', stripeSubscriptionId: 'sub_private' } as never,
      plan: plans[1],
    })
    expect(capture.mock.calls).toEqual([['person', 'subscription_started', { plan: 'pro', status: 'active', source: 'checkout' }]])
  })

  it('counts a change of plan with the plan before it', async () => {
    expect(await update({ items: items('price_supporter') })).toEqual([
      ['person', 'subscription_changed', { change: 'plan', plan: 'pro', previous_plan: 'supporter', status: 'active' }],
    ])
  })

  it('counts a failed payment once', async () => {
    expect(await update({ status: 'active' }, { status: 'past_due' })).toEqual([
      ['person', 'subscription_payment_failed', { plan: 'pro', status: 'past_due' }],
    ])
    expect(await update({ status: 'past_due' }, { status: 'unpaid' })).toEqual([])
  })

  it('counts a payment that went through after failing', async () => {
    expect(await update({ status: 'past_due' })).toEqual([
      ['person', 'subscription_changed', { change: 'payment_recovered', plan: 'pro', status: 'active' }],
    ])
  })

  it('counts a cancellation someone took back', async () => {
    expect(await update({ cancel_at_period_end: true })).toEqual([
      ['person', 'subscription_changed', { change: 'cancellation_withdrawn', plan: 'pro', status: 'active' }],
    ])
  })

  it.each([
    ['a renewal', { items: items('price_pro') }, {}],
    ['the end of checkout', { status: 'incomplete' }, {}],
    ['a scheduled cancellation, which has its own event', { cancel_at_period_end: false }, { cancel_at_period_end: true }],
  ])('does not count %s', async (_name, previous, current) => {
    expect(await update(previous, current)).toEqual([])
  })
})
