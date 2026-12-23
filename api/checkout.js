import { createClient } from '@supabase/supabase-js'
import { PLAN_IDS, dodoBaseUrl, productIdForPlan } from './_dodo.js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

// The site's own palette (index.html :root), so the form embedded in the
// upgrade popup looks like part of the page.
//
// Do not set text_primary, text_secondary or border_primary: Dodo also writes
// them into variables its page reads as hsl(var(--foreground)), where a colour
// value is invalid. The headings and the prefilled email then turn black, which
// is unreadable in dark mode. Dodo's own defaults for these are near-white.
const CHECKOUT_THEME = {
  radius: '10px',
  dark: {
    bg_primary: '#0e1422', bg_secondary: '#131c2e',
    border_secondary: '#1c2740', text_placeholder: '#94a3b8',
    button_primary: '#63b3ed', button_primary_hover: '#4299e1', button_text_primary: '#07090f',
    input_focus_border: '#63b3ed',
  },
  light: {
    bg_primary: '#ffffff', bg_secondary: '#f1f5f9',
    border_secondary: '#e2e8f0', text_placeholder: '#64748b',
    button_primary: '#2563eb', button_primary_hover: '#1d4ed8', button_text_primary: '#ffffff',
    input_focus_border: '#2563eb',
  },
}

// Creates a Dodo Payments checkout session for the signed-in user and returns
// its hosted URL. Body: { plan: 'credits'|'annual'|'lifetime', lang?: 'ar'|'en',
//         theme?: 'dark'|'light', platform?: 'app' }
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).end()

  const auth = req.headers.authorization || ''
  if (!auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Unauthorized' })

  const { data: { user }, error: authErr } = await supabase.auth.getUser(auth.slice(7))
  if (authErr || !user) return res.status(401).json({ error: 'Invalid token' })

  const email = user.email?.toLowerCase().trim()
  if (!email) return res.status(400).json({ error: 'No email' })

  const { plan, lang, theme, platform } = req.body || {}
  if (!PLAN_IDS.includes(plan)) return res.status(400).json({ error: 'Invalid plan' })

  const apiKey = process.env.DODO_PAYMENTS_API_KEY
  const productId = productIdForPlan(plan)
  if (!apiKey || !productId) {
    console.error('[checkout] Dodo Payments is not configured for plan:', plan)
    return res.status(500).json({ error: 'Payment is not configured' })
  }

  const origin = `https://${req.headers.host}`
  const isApp = platform === 'app'

  try {
    const r = await fetch(`${dodoBaseUrl()}/checkouts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        product_cart: [{ product_id: productId, quantity: 1 }],
        customer: { email },
        billing_address: { country: 'SA' },
        billing_currency: 'SAR',
        // The webhook uses this to find the account and plan to activate.
        metadata: { user_id: user.id, account_email: email, plan },
        // In the app, this deep link is what closes the in-app browser.
        return_url: isApp ? 'moatherpro://payment-success' : `${origin}/thankyou`,
        // Country is prefilled; this drops the street/city fields.
        minimal_address: true,
        customization: {
          force_language: lang === 'en' ? 'en' : 'ar',
          theme: theme === 'light' ? 'light' : 'dark',
          theme_config: CHECKOUT_THEME,
        },
        feature_flags: {
          single_page: true,
          redirect_immediately: true,
          allow_phone_number_collection: false,
          // Keeps the payment's email equal to the account's email.
          allow_customer_editing_email: false,
        },
      }),
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok || !body.checkout_url) {
      console.error('[checkout] Dodo Payments error:', r.status, JSON.stringify(body))
      return res.status(502).json({ error: 'Could not start checkout' })
    }
    return res.status(200).json({ checkout_url: body.checkout_url })
  } catch (e) {
    console.error('[checkout] Request failed:', e.message)
    return res.status(502).json({ error: 'Could not start checkout' })
  }
}
