import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), resend: vi.fn(), send: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }));
vi.mock('resend', () => ({
    Resend: class {
        constructor(key) {
            mocks.resend(key);
            this.emails = { send: mocks.send };
        }
    },
}));

import handler from '../../api/report.js';

const reportId = '11111111-1111-4111-8111-111111111111';
const viewerId = '22222222-2222-4222-8222-222222222222';
const otherUserId = '33333333-3333-4333-8333-333333333333';

function query(data, error = null) {
    return {
        select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data, error }),
    };
}

describe('saved report and block notification API', () => {
    let database;
    let ticket;
    let message;
    let block;
    let request;
    let response;
    const storedReport = (type = 'listing', reason = 'Misleading listing') => ({
        content: `Community report\nType: ${type}\nTarget ID: ${otherUserId}\nDetails: Reason: ${reason}`,
        created_at: '2026-07-01T12:00:00.000Z',
    });

    beforeEach(() => {
        vi.resetAllMocks();
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
        vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test-service-key');
        vi.stubEnv('RESEND_API_KEY', 'test-resend-key');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        ticket = query({ id: reportId });
        message = query(storedReport());
        block = query({ created_at: '2026-01-01T12:00:00.000Z' });
        database = {
            auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: viewerId } }, error: null }) },
            from: vi.fn((table) => ({ support_tickets: ticket, support_messages: message, user_blocks: block })[table]),
        };
        mocks.createClient.mockReturnValue(database);
        mocks.send.mockResolvedValue({ data: { id: 'email-id' }, error: null });
        request = { method: 'POST', headers: { authorization: 'Bearer test-token' }, body: { action: 'report', reportId } };
        response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), end: vi.fn() };
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('answers unauthenticated native/web preflight requests with the required CORS headers', async () => {
        request = { method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } };
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*');
        expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Methods', 'POST, OPTIONS');
        expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        expect(mocks.createClient).not.toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it.each([['listing', 'Listing'], ['seller', 'Profile'], ['chat', 'Chat']])('emails persisted %s reports with verified ownership, UK time and a stable idempotency key', async (type, label) => {
        message.maybeSingle.mockResolvedValue({ data: storedReport(type, '<img src=x onerror="bad"> & unsafe'), error: null });
        request.body.reporterId = 'forged-reporter';
        request.body.reason = 'forged reason';
        await handler(request, response);
        expect(ticket.eq).toHaveBeenCalledWith('user_id', viewerId);
        expect(message.eq).toHaveBeenCalledWith('sender_id', viewerId);
        expect(mocks.resend).toHaveBeenCalledWith('test-resend-key');
        expect(mocks.send).toHaveBeenCalledExactlyOnceWith({
            from: 'ArkCards Safety <security@arkcards.com>',
            to: ['neslirawles@yahoo.co.uk', 'arkana.tarot.market@gmail.com'],
            subject: '🚨 ARKCARDS SAFETY ALERT: New Report / Block Filed',
            html: expect.any(String),
        }, { idempotencyKey: `safety-report/${reportId}` });
        const html = mocks.send.mock.calls[0][0].html;
        expect(html).toContain(`>${label}</dd>`);
        expect(html).toContain(viewerId);
        expect(html).toContain(otherUserId);
        expect(html).toContain('&lt;img src=x onerror=&quot;bad&quot;&gt; &amp; unsafe');
        expect(html).not.toMatch(/<img|forged-reporter|forged reason/);
        expect(html).toContain('13:00:00 BST');
        expect(response.status).toHaveBeenCalledWith(200);
    });

    it('only notifies for an existing block, includes the blocked user and source, and uses winter UK time', async () => {
        request.body = { action: 'block', blockedUserId: otherUserId, targetType: 'chat', targetId: 'chat-context' };
        await handler(request, response);
        expect(block.eq.mock.calls).toEqual([['blocker_id', viewerId], ['blocked_id', otherUserId]]);
        const [email, options] = mocks.send.mock.calls[0];
        expect(email.html).toContain('>Block</dd>');
        expect(email.html).toContain('>Chat</dd>');
        expect(email.html).toContain(otherUserId);
        expect(email.html).toContain('chat-context');
        expect(email.html).toContain('No additional reason was requested.');
        expect(email.html).toContain('12:00:00 GMT');
        expect(options.idempotencyKey).toBe(`safety-block/${viewerId}/${otherUserId}/2026-01-01T12:00:00.000Z`);
        expect(response.status).toHaveBeenCalledWith(200);
    });

    it.each(['missing', 'expired'])('rejects a %s session without sending email', async (session) => {
        if (session === 'missing') request.headers = {};
        else database.auth.getUser.mockResolvedValue({ data: { user: null }, error: new Error('Expired') });
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(401);
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it.each([
        '{invalid json',
        { action: 'unblock' },
        { action: 'report', reportId: 'invalid' },
        { action: 'block', blockedUserId: otherUserId, targetType: '__proto__', targetId: 'deck' },
    ])('rejects invalid notification input without accessing the database: %j', async (body) => {
        request.body = body;
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(400);
        expect(database.from).not.toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it.each(['report', 'block'])('rejects notifications without a saved %s belonging to the caller', async (action) => {
        if (action === 'report') ticket.maybeSingle.mockResolvedValue({ data: null, error: null });
        else {
            request.body = { action: 'block', blockedUserId: otherUserId, targetType: 'seller', targetId: otherUserId };
            block.maybeSingle.mockResolvedValue({ data: null, error: null });
        }
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(404);
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('does not email an ordinary support ticket as a community report', async () => {
        message.maybeSingle.mockResolvedValue({ data: { content: 'Please help with my order.' }, error: null });
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(404);
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('surfaces and logs missing Resend configuration', async () => {
        vi.stubEnv('RESEND_API_KEY', '');
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(503);
        expect(console.error).toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('surfaces and logs a database failure without sending email', async () => {
        ticket.maybeSingle.mockResolvedValue({ data: null, error: new Error('Database unavailable') });
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(500);
        expect(console.error).toHaveBeenCalled();
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('surfaces and logs provider rejection rather than claiming delivery', async () => {
        mocks.send.mockResolvedValue({ data: null, error: { message: 'Sender domain not verified' } });
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(502);
        expect(response.json).toHaveBeenCalledWith({ error: 'Unable to send the safety email notification.' });
        expect(console.error).toHaveBeenCalled();
    });
});
