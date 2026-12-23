import { stripe, type StripeOptions } from '@better-auth/stripe'
import { Stripe } from 'stripe'
import { storagePlans } from '../core/plans'
import type { Telemetry } from '../core/types'
import { hostedDeployment } from './hosted'

const billingKeys = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_SUPPORTER_PRICE_ID', 'STRIPE_PRO_PRICE_ID'] as const
export const STRIPE_PREVIEW_PR_METADATA_KEY = 'stlquest_preview_pr'

type BillingConfig = {
  secretKey: string
  webhookSecret: string
  supporterPriceId: string
  proPriceId: string
}

export function stripePlanDefinitions(config: Pick<BillingConfig, 'supporterPriceId' | 'proPriceId'>) {
  return [
    {
      name: 'supporter',
      priceId: config.supporterPriceId,
      limits: { storageBytes: storagePlans.supporter.quotaBytes },
    },
    {
      name: 'pro',
      priceId: config.proPriceId,
      limits: { storageBytes: storagePlans.pro.quotaBytes },
    },
  ]
}

type SubscriptionOptions = Extract<StripeOptions['subscription'], { enabled: true }>
type SubscriptionUpdate = Parameters<NonNullable<SubscriptionOptions['onSubscriptionUpdate']>>[0]

const PAYMENT_FAILED_STATUSES: ReadonlySet<unknown> = new Set(['past_due', 'unpaid'])
const failedPayment = (status: unknown) => PAYMENT_FAILED_STATUSES.has(status)

/**
 * What a Stripe update changed, from the earlier values Stripe sends with it. Undefined for an update with nothing to
 * count: a renewal, a scheduled cancellation, which has its own callback, or the end of checkout.
 */
export function subscriptionUpdateEvent(
  { event, stripeSubscription, subscription }: Pick<SubscriptionUpdate, 'event' | 'stripeSubscription' | 'subscription'>,
  plans: ReturnType<typeof stripePlanDefinitions>,
) {
  const previous = (event.data.previous_attributes ?? {}) as Partial<SubscriptionUpdate['stripeSubscription']>
  const { status } = stripeSubscription
  const { plan } = subscription
  if (previous.status !== undefined && failedPayment(status) && !failedPayment(previous.status))
    return { event: 'subscription_payment_failed', properties: { plan, status } }
  const changed = (change: string, properties = {}) => ({
    event: 'subscription_changed',
    properties: { change, plan, status, ...properties },
  })
  const previousPlan = plans.find(({ priceId }) => previous.items?.data.some(({ price }) => price.id === priceId))?.name
  if (previousPlan && previousPlan !== plan) return changed('plan', { previous_plan: previousPlan })
  if (failedPayment(previous.status) && status === 'active') return changed('payment_recovered')
  const wasEnding = previous.cancel_at_period_end === true || typeof previous.cancel_at === 'number'
  if (wasEnding && !stripeSubscription.cancel_at_period_end && !stripeSubscription.cancel_at) return changed('cancellation_withdrawn')
  return undefined
}

/**
 * Counts what happens to subscriptions, as the account each belongs to: plan names and statuses, never an amount, a Stripe
 * ID, or what someone wrote when they cancelled.
 */
export function subscriptionTelemetry(capture: Telemetry['capture'], plans: ReturnType<typeof stripePlanDefinitions>) {
  return {
    onSubscriptionComplete: async ({ subscription, plan }) =>
      capture(subscription.referenceId, 'subscription_started', { plan: plan.name, status: subscription.status, source: 'checkout' }),
    onSubscriptionCreated: async ({ subscription, plan }) =>
      capture(subscription.referenceId, 'subscription_started', { plan: plan.name, status: subscription.status, source: 'stripe' }),
    onSubscriptionUpdate: async (update) => {
      const counted = subscriptionUpdateEvent(update, plans)
      if (counted) capture(update.subscription.referenceId, counted.event, counted.properties)
    },
    onSubscriptionCancel: async ({ subscription }) =>
      capture(subscription.referenceId, 'subscription_cancel_scheduled', { plan: subscription.plan }),
    onSubscriptionDeleted: async ({ subscription }) => capture(subscription.referenceId, 'subscription_ended', { plan: subscription.plan }),
  } satisfies Partial<SubscriptionOptions>
}

export function checkoutSessionParams() {
  return {
    params: {
      managed_payments: { enabled: true as const },
      allow_promotion_codes: true,
      payment_method_collection: 'if_required' as const,
    },
  }
}

export function billingAvailable() {
  return resolveBillingConfig() !== undefined
}

export function stripeBillingPlugin(capture: Telemetry['capture'] = () => undefined) {
  const config = resolveBillingConfig()
  if (!config) return undefined
  const plans = stripePlanDefinitions(config)
  const previewPrNumber = process.env.STRIPE_PREVIEW_PR_NUMBER?.trim()
  return stripe({
    stripeClient: new Stripe(config.secretKey),
    stripeWebhookSecret: config.webhookSecret,
    createCustomerOnSignUp: Boolean(previewPrNumber),
    ...(previewPrNumber && {
      getCustomerCreateParams: async () => ({ metadata: { [STRIPE_PREVIEW_PR_METADATA_KEY]: previewPrNumber } }),
    }),
    subscription: {
      enabled: true,
      plans,
      getCheckoutSessionParams: ({ user, plan }) => {
        capture(user.id, 'plan_checkout_started', { plan: plan.name })
        return checkoutSessionParams()
      },
      ...subscriptionTelemetry(capture, plans),
    },
  })
}

/** Ends a Stripe subscription now rather than at the end of the billing period, as deleting an account needs. */
export async function cancelStripeSubscriptionNow(subscriptionId: string) {
  const config = resolveBillingConfig()
  if (!config) throw new Error('Stripe billing is not configured')
  await new Stripe(config.secretKey).subscriptions.cancel(subscriptionId)
}

function resolveBillingConfig() {
  if (!hostedDeployment()) return undefined
  const values = billingKeys.map((key) => process.env[key]?.trim())
  const configured = values.filter(Boolean).length
  if (!configured) return undefined
  if (configured !== billingKeys.length) throw new Error(`Stripe billing requires ${billingKeys.join(', ')}`)
  const [secretKey, webhookSecret, supporterPriceId, proPriceId] = values as [string, string, string, string]
  return { secretKey, webhookSecret, supporterPriceId, proPriceId } satisfies BillingConfig
}
