import reportHandler from '../server/lib/report-handler.js';
import supportHandler from '../server/lib/support-handler.js';
import messageEmailHandler from '../server/lib/message-email-handler.js';
import sitemapHandler from '../server/lib/sitemap-handler.js';

// Combined to stay within Vercel's serverless function limit; /api/support, /api/report and /sitemap.xml rewrite here.
const HANDLERS = { report: reportHandler, support: supportHandler, 'new-message-email': messageEmailHandler, sitemap: sitemapHandler };

export default async function handler(req, res) {
    const action = req.query?.action;
    if (typeof action === 'string' && Object.hasOwn(HANDLERS, action)) return HANDLERS[action](req, res);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Unknown community action.' });
}
