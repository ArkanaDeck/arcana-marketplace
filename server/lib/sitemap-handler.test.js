import { describe, expect, it, vi, afterEach } from 'vitest';
import { buildSitemapXml, createSitemapHandler } from './sitemap-handler.js';

function mockResponse() {
    const res = { headers: {}, statusCode: 0, body: undefined };
    res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
    res.status = (code) => { res.statusCode = code; return res; };
    res.send = (body) => { res.body = body; return res; };
    return res;
}

function mockClient(pages) {
    const calls = [];
    const query = {
        select: () => query,
        eq: (column, value) => { calls.push([column, value]); return query; },
        order: () => query,
        range: (from) => Promise.resolve(pages[from / 1000] ?? { data: [], error: null }),
    };
    return { calls, client: { from: () => query } };
}

afterEach(() => vi.unstubAllEnvs());

describe('sitemap handler', () => {
    it('escapes listing ids and includes the homepage and marketplace', () => {
        const xml = buildSitemapXml([{ id: 'a&b', created_at: '2026-12-01T00:00:00Z' }], new Date('2026-12-09T00:00:00Z'));
        expect(xml).toContain('<loc>https://arkcards.com/</loc>');
        expect(xml).toContain('<loc>https://arkcards.com/marketplace</loc>');
        expect(xml).toContain('<loc>https://arkcards.com/decks/a%26b</loc><lastmod>2026-12-01T00:00:00.000Z</lastmod>');
    });

    it('serves every live listing across pages as XML, filtered to approved active decks', async () => {
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
        const firstPage = Array.from({ length: 1000 }, (_, index) => ({ id: `deck-${index}`, created_at: '2026-12-01T00:00:00Z' }));
        const { client, calls } = mockClient([{ data: firstPage, error: null }, { data: [{ id: 'deck-last', created_at: null }], error: null }]);
        const res = mockResponse();
        await createSitemapHandler(() => client)({ method: 'GET' }, res);
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toBe('application/xml; charset=utf-8');
        expect(res.body.match(/<url>/g)).toHaveLength(1003);
        expect(res.body).toContain('<loc>https://arkcards.com/decks/deck-last</loc><changefreq>');
        expect(calls).toEqual(expect.arrayContaining([['status', 'active'], ['is_active', true], ['review_status', 'approved']]));
    });

    it('returns a retryable error instead of an empty sitemap when Supabase fails', async () => {
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
        const { client } = mockClient([{ data: null, error: new Error('down') }]);
        const res = mockResponse();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await createSitemapHandler(() => client)({ method: 'GET' }, res);
        expect(res.statusCode).toBe(503);
    });
});
