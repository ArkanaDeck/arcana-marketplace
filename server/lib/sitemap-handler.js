import { createClient } from '@supabase/supabase-js';
import { logServerError } from './server-logger.js';

const SITE_URL = 'https://arkcards.com';
const PAGE_SIZE = 1000;
const MAX_LISTINGS = 45000;
const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (char) => XML_ESCAPES[char]);

function urlEntry(loc, lastmod, changefreq, priority) {
    const date = lastmod && !Number.isNaN(Date.parse(lastmod)) ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : '';
    return `<url><loc>${escapeXml(loc)}</loc>${date}<changefreq>${changefreq}</changefreq><priority>${priority}</priority></url>`;
}

export function buildSitemapXml(listings, now = new Date()) {
    const entries = [
        urlEntry(`${SITE_URL}/`, now.toISOString(), 'daily', '1.0'),
        urlEntry(`${SITE_URL}/marketplace`, now.toISOString(), 'daily', '0.9'),
        ...listings.map((listing) => urlEntry(`${SITE_URL}/decks/${encodeURIComponent(listing.id)}`, listing.created_at, 'weekly', '0.8')),
    ];
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join('')}</urlset>\n`;
}

// Mirrors the public marketplace query so only live, approved decks are indexed.
export async function fetchLiveListings(client) {
    const listings = [];
    for (let from = 0; from < MAX_LISTINGS; from += PAGE_SIZE) {
        const { data, error } = await client.from('listings')
            .select('id, created_at')
            .eq('status', 'active')
            .eq('is_active', true)
            .eq('review_status', 'approved')
            .order('created_at', { ascending: false })
            .range(from, from + PAGE_SIZE - 1);
        if (error) throw error;
        listings.push(...(data || []));
        if (!data || data.length < PAGE_SIZE) break;
    }
    return listings;
}

export function createSitemapHandler(createSupabaseClient = createClient) {
    return async function sitemapHandler(req, res) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.setHeader('Allow', 'GET, HEAD');
            return res.status(405).send('Method not allowed.');
        }
        const url = process.env.VITE_SUPABASE_URL;
        const key = process.env.VITE_SUPABASE_ANON_KEY;
        try {
            if (!url || !key) throw new Error('Supabase configuration required for sitemap.');
            const client = createSupabaseClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
            const xml = buildSitemapXml(await fetchLiveListings(client));
            res.setHeader('Content-Type', 'application/xml; charset=utf-8');
            res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
            return res.status(200).send(req.method === 'HEAD' ? '' : xml);
        } catch (error) {
            logServerError('sitemap', error);
            // A 5xx makes crawlers retry later instead of dropping previously indexed deck URLs.
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('Retry-After', '3600');
            return res.status(503).send('Sitemap temporarily unavailable.');
        }
    };
}

export default createSitemapHandler();
