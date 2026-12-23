// Shared Dodo Payments configuration for /api/checkout and /api/dodo-webhook.

// The environment is a server setting on purpose: a client-controlled test
// switch would let anyone unlock a plan with a test card.
export function dodoBaseUrl() {
  return process.env.DODO_PAYMENTS_ENVIRONMENT === 'test_mode'
    ? 'https://test.dodopayments.com'
    : 'https://live.dodopayments.com'
}

export const PLAN_IDS = ['credits', 'annual', 'lifetime']

// Product IDs from the Dodo dashboard (they differ between test and live mode).
export function productIdForPlan(plan) {
  return {
    credits:  process.env.DODO_PRODUCT_CREDITS,   // 49 SAR  — one-time, 10 credits
    annual:   process.env.DODO_PRODUCT_ANNUAL,    // 149 SAR — yearly subscription
    lifetime: process.env.DODO_PRODUCT_LIFETIME,  // 349 SAR — one-time
  }[plan]
}

export function planForProductId(productId) {
  if (!productId) return null
  return PLAN_IDS.find(plan => productIdForPlan(plan) === productId) || null
}
