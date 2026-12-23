import { createClient } from '@supabase/supabase-js'
import { dodoBaseUrl } from './_dodo.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

// Returns a Dodo customer portal link for the signed-in user, where they can
// cancel the yearly renewal, change the card and download invoices.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).end()

  const auth = req.headers.authorization || ''
  if (!auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' })

  const { data: { user }, error: authErr } = await supabase.auth.getUser(auth.slice(7))
  if (authErr || !user) return res.status(401).json({ error: 'Invalid token' })

  // Always the token's email, never one from the request: the link signs its
  // holder in to that customer's billing.
  const email = user.email?.toLowerCase().trim()
  if (!email) return res.status(400).json({ error: 'No email' })

  const apiKey = process.env.DODO_PAYMENTS_API_KEY
  if (!apiKey) return res.status(500).json({ error: 'Payment is not configured' })

  const dodo = async (path, options) => {
    const r = await fetch(dodoBaseUrl() + path, {
      ...options,
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    if (!r.ok) throw new Error(`Dodo ${r.status}: ${await r.text()}`)
    return r.json()
  }

  try {
    const { items = [] } = await dodo(`/customers?email=${encodeURIComponent(email)}`)
    const customer = items.find(c => c.email?.toLowerCase().trim() === email)
    if (!customer) return res.status(404).json({ error: 'No purchases' })

    const returnUrl = encodeURIComponent(`https://${req.headers.host}/dashboard`)
    const { link } = await dodo(
      `/customers/${encodeURIComponent(customer.customer_id)}/customer-portal/session?return_url=${returnUrl}`,
      { method: 'POST' }
    )
    return res.status(200).json({ url: link })
  } catch (e) {
    console.error('[portal]', e.message)
    return res.status(502).json({ error: 'Could not open the portal' })
  }
}
