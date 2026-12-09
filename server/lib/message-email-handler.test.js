import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), user: vi.fn(), send: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: mocks.from, rpc: mocks.rpc, auth: { admin: { getUserById: mocks.user } } }) }));
vi.mock('resend', () => ({ Resend: class { emails = { send: mocks.send }; } }));
vi.mock('./server-logger.js', () => ({ logServerError: vi.fn() }));
import handler from './message-email-handler.js';

let job;
let request;
function response() {
    return { statusCode: 0, body: null, setHeader: vi.fn(), status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'server-only-key');
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://project.supabase.co');
    job = { message_id: 'message-1', recipient_id: 'recipient-1', read_at: null, email_complete: false, created_at: new Date(Date.now() - 60000).toISOString() };
    const query = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), single: vi.fn(async () => ({ data: job, error: null })) };
    mocks.from.mockReturnValue(query);
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.user.mockResolvedValue({ data: { user: { email: 'recipient@example.test' } }, error: null });
    mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
    request = {
        method: 'POST', headers: { authorization: 'Bearer server-only-key' },
        body: { notificationId: '12345678-1234-1234-1234-123456789abc', content: { subject: 'New message', text: 'Reply in app', html: '<p>Reply in app</p>' }, to: 'attacker@example.test' },
    };
});

describe('server-only message email gateway', () => {
    it('uses the saved recipient, existing Resend secret, and per-message idempotency', async () => {
        const res = response();
        await handler(request, res);
        expect(res.statusCode).toBe(200);
        expect(mocks.user).toHaveBeenCalledWith('recipient-1');
        expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ to: ['recipient@example.test'], subject: 'New message' }), { idempotencyKey: 'new-message/message-1' });
    });
    it.each(['Bearer ordinary-user-jwt', '', 'Bearer server-only-key-extra'])('rejects unauthorized caller %s before database access', async (authorization) => {
        request.headers.authorization = authorization;
        const res = response();
        await handler(request, res);
        expect(res.statusCode).toBe(401);
        expect(mocks.from).not.toHaveBeenCalled();
    });
    it.each(['read', 'complete', 'rate-limited'])('does not email %s notifications', async (reason) => {
        if (reason === 'read') job.read_at = new Date().toISOString();
        if (reason === 'complete') job.email_complete = true;
        if (reason === 'rate-limited') mocks.rpc.mockResolvedValue({ data: false, error: null });
        const res = response();
        await handler(request, res);
        expect(res.statusCode).toBe(200);
        expect(res.body.skipped).toBe(true);
        expect(mocks.send).not.toHaveBeenCalled();
    });
    it('returns a retryable failure if Resend does not accept delivery', async () => {
        mocks.send.mockResolvedValue({ data: null, error: { message: 'Provider unavailable.' } });
        const res = response();
        await handler(request, res);
        expect(res.statusCode).toBe(502);
        expect(res.body).not.toHaveProperty('notified');
    });
});
