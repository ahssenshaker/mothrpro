import { createClient } from '@supabase/supabase-js'
import { Webhook } from 'standardwebhooks'
import crypto from 'crypto'
import { PLAN_IDS, planForProductId } from './_dodo.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

const CREDITS_PER_PURCHASE = 10

async function getRawBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

// Supabase returns errors instead of throwing. A swallowed error here means a
// paid customer never gets their plan, so turn it into a 500: Dodo retries.
function must({ data, error }) {
  if (error) throw new Error(error.message)
  return data
}

function resolvePlan(data) {
  const productId = data.product_id || data.product_cart?.[0]?.product_id
  const metaPlan = data.metadata?.plan
  return planForProductId(productId) || (PLAN_IDS.includes(metaPlan) ? metaPlan : null)
}

function resolveAccount(data) {
  return {
    userId: data.metadata?.user_id || null,
    email: (data.metadata?.account_email || data.customer?.email || '').toLowerCase().trim(),
  }
}

async function findSubscriber(email) {
  return must(await supabase
    .from('subscribers')
    .select('id, plan, credits_remaining, expires_at')
    .eq('email', email)
    .maybeSingle())
}

async function saveSubscriber(sub, account, updates) {
  if (sub) {
    must(await supabase.from('subscribers').update(updates).eq('id', sub.id))
  } else {
    must(await supabase.from('subscribers').insert({
      id: account.userId || crypto.randomUUID(),
      email: account.email,
      ...updates,
    }))
  }
}

const isLifetime = sub => sub?.plan === 'pro' && !sub.expires_at
const isActivePro = sub =>
  sub?.plan === 'pro' && (!sub.expires_at || new Date(sub.expires_at) > new Date())

// ─── Grants ──────────────────────────────────────────────────────────────────

async function grantCredits(account) {
  const sub = await findSubscriber(account.email)
  const updates = {
    credits_remaining: (sub?.credits_remaining || 0) + CREDITS_PER_PURCHASE,
    activated_at: new Date().toISOString(),
  }
  // An expired pro must become 'credits', otherwise the credits are unusable.
  if (sub?.plan !== 'admin' && !isActivePro(sub)) {
    updates.plan = 'credits'
    updates.expires_at = null
  }
  await saveSubscriber(sub, account, updates)
}

async function grantLifetime(account) {
  const sub = await findSubscriber(account.email)
  if (sub?.plan === 'admin') return
  await saveSubscriber(sub, account, {
    plan: 'pro', expires_at: null, activated_at: new Date().toISOString(),
  })
}

async function grantAnnual(account, nextBillingDate) {
  const sub = await findSubscriber(account.email)
  // Someone who upgraded to lifetime may still have a running subscription;
  // its renewal must not turn their permanent access into an expiring one.
  if (sub?.plan === 'admin' || isLifetime(sub)) return
  let expiresAt = nextBillingDate
    ? new Date(nextBillingDate)
    : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
  // Events can arrive out of order — never shorten access already granted.
  if (isActivePro(sub) && new Date(sub.expires_at) > expiresAt) expiresAt = new Date(sub.expires_at)
  await saveSubscriber(sub, account, {
    plan: 'pro', expires_at: expiresAt.toISOString(), activated_at: new Date().toISOString(),
  })
}

// ─── Payments ────────────────────────────────────────────────────────────────

async function handlePaymentSucceeded(data) {
  const plan = resolvePlan(data)
  const account = resolveAccount(data)
  if (!plan || !account.email) {
    console.error('[dodo] Paid but not matched to a plan/account — payment:', data.payment_id)
    return
  }

  // Claim the payment first. Dodo delivers an event at least once, and without
  // this a repeated delivery would add the credits twice.
  const { error } = await supabase.from('dodo_payments').insert({
    payment_id: data.payment_id,
    subscription_id: data.subscription_id || null,
    user_id: account.userId,
    email: account.email,
    plan,
    status: 'processing',
  })
  if (error) {
    if (error.code !== '23505') throw new Error(error.message)
    const existing = must(await supabase.from('dodo_payments')
      .select('status').eq('payment_id', data.payment_id).single())
    if (existing.status === 'processing') throw new Error('payment is still being processed')
    return
  }

  try {
    if (plan === 'credits') await grantCredits(account)
    else if (plan === 'lifetime') await grantLifetime(account)
    // annual: access comes from the subscription.* events, which carry the
    // renewal date. The payment is recorded only so a refund can be matched.
  } catch (e) {
    await supabase.from('dodo_payments').delete().eq('payment_id', data.payment_id)
    throw e
  }
  must(await supabase.from('dodo_payments')
    .update({ status: 'processed' }).eq('payment_id', data.payment_id))
  console.log('✅ [dodo] Payment processed:', plan, data.payment_id)
}

async function revokePayment(paymentId) {
  // Only one delivery can move processed → refunded, so it runs once.
  const claimed = must(await supabase.from('dodo_payments')
    .update({ status: 'refunded' })
    .eq('payment_id', paymentId).eq('status', 'processed')
    .select('email, plan'))
  if (!claimed.length) {
    const existing = must(await supabase.from('dodo_payments')
      .select('status').eq('payment_id', paymentId).maybeSingle())
    if (existing?.status === 'processing') throw new Error('payment is still being processed')
    if (!existing) console.warn('[dodo] Refund for an unknown payment:', paymentId)
    return
  }

  const { email, plan } = claimed[0]
  try {
    const sub = await findSubscriber(email)
    if (!sub || sub.plan === 'admin') return

    const updates = {}
    let credits = sub.credits_remaining || 0
    if (plan === 'credits') {
      credits = Math.max(0, credits - CREDITS_PER_PURCHASE)
      updates.credits_remaining = credits
      if (sub.plan === 'credits' && credits === 0) updates.plan = 'free'
    } else if (sub.plan === 'pro' && isLifetime(sub) === (plan === 'lifetime')) {
      // Revoke only what this payment granted: refunding the annual plan after
      // an upgrade to lifetime must leave the lifetime access alone.
      updates.plan = credits > 0 ? 'credits' : 'free'
      updates.expires_at = null
    }
    if (Object.keys(updates).length) {
      must(await supabase.from('subscribers').update(updates).eq('id', sub.id))
    }
  } catch (e) {
    await supabase.from('dodo_payments').update({ status: 'processed' }).eq('payment_id', paymentId)
    throw e
  }
  console.log('🔴 [dodo] Revoked:', plan, paymentId)
}

// ─── Handler ─────────────────────────────────────────────────────────────────

async function handleEvent(type, data) {
  switch (type) {
    case 'payment.succeeded':
      return handlePaymentSucceeded(data)

    case 'subscription.active':
    case 'subscription.renewed':
    case 'subscription.unpaused': {
      const account = resolveAccount(data)
      if (resolvePlan(data) !== 'annual' || !account.email) {
        console.error('[dodo] Subscription not matched:', data.subscription_id)
        return
      }
      if (data.status && data.status !== 'active') return
      await grantAnnual(account, data.next_billing_date)
      console.log('✅ [dodo] Annual active:', data.subscription_id, '→', data.next_billing_date)
      return
    }

    case 'subscription.past_due': {
      // Renewal failed but Dodo is still retrying: keep access through the
      // grace period.
      const account = resolveAccount(data)
      if (resolvePlan(data) === 'annual' && account.email && data.past_due_ends_at) {
        await grantAnnual(account, data.past_due_ends_at)
      }
      return
    }

    case 'refund.succeeded':
      if (data.is_partial) return
      return revokePayment(data.payment_id)

    case 'dispute.lost':
      return revokePayment(data.payment_id)

    // Cancelled / on_hold / expired subscriptions need no action:
    // expires_at is the end of the paid period, and access stops there.
    default:
      return
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end()

  const secret = process.env.DODO_PAYMENTS_WEBHOOK_KEY
  if (!secret) {
    console.error('DODO_PAYMENTS_WEBHOOK_KEY not set')
    return res.status(500).json({ error: 'Server misconfigured' })
  }

  const rawBody = await getRawBody(req)
  let event
  try {
    event = new Webhook(secret).verify(rawBody, {
      'webhook-id': req.headers['webhook-id'] || '',
      'webhook-signature': req.headers['webhook-signature'] || '',
      'webhook-timestamp': req.headers['webhook-timestamp'] || '',
    })
  } catch (e) {
    console.error('[dodo] Webhook verification failed:', e.message)
    return res.status(401).json({ error: 'Unauthorized' })
  }

  try {
    await handleEvent(event.type, event.data || {})
    return res.status(200).json({ ok: true })
  } catch (e) {
    console.error('[dodo] Webhook failed:', event.type, e.message)
    return res.status(500).json({ error: 'Processing failed' })
  }
}

export const config = { api: { bodyParser: false } }
