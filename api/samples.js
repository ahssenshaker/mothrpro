import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
)

// The free examples on /landing. Everything returned here is public, so only
// these ids are served and only the fields the page shows. To feature someone
// else, change the ids.
const SAMPLE_IDS = [735, 142, 529]

function publicRecord(r) {
  const platforms = {}
  for (const [name, p] of Object.entries(r.platforms || {})) {
    const prices = Object.fromEntries(
      Object.entries(p?.prices || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)])
    )
    if (!Object.keys(prices).length) continue
    platforms[name] = { followers: p.followersNum > 0 ? p.followers : null, url: p.url || null, prices }
  }
  return {
    id: r.id,
    name: r.name, name_en: r.name_en || '',
    specialization: r.specialization, specialization_en: r.specialization_en || '',
    regions: r.regions || [], regions_en: r.regions_en || [],
    ages: r.followersAges || [],
    totalFormatted: r.totalFormatted,
    platforms,
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).end()
  const { data, error } = await supabase.from('influencers').select('*').in('id', SAMPLE_IDS)
  if (error) {
    console.error('[samples]', error.message)
    res.setHeader('Cache-Control', 'no-store')
    return res.status(500).json({ data: [] })
  }
  res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400')
  const byId = new Map(data.map(r => [Number(r.id), r]))
  return res.status(200).json({
    data: SAMPLE_IDS.map(id => byId.get(id)).filter(Boolean).map(publicRecord)
      .filter(r => Object.keys(r.platforms).length),
  })
}
