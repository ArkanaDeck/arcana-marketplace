import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: mocks.createClient }));

import handler from './support-handler.js';
import communityHandler from '../../api/community.js';

const userId = '22222222-2222-4222-8222-222222222222';
const ticketId = '11111111-1111-4111-8111-111111111111';
const savedMessage = { id: 'message-id', sender_id: userId, text: 'Where is my *order_1* [deck]?', created_at: '2026-07-01T12:00:00.000Z' };

function insertQuery(data, error = null) {
    return { insert: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data, error }) };
}

describe('crystal ball support API', () => {
    let tickets;
    let messages;
    let request;
    let response;
    let fetchMock;

    beforeEach(() => {
        vi.resetAllMocks();
        vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
        vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key');
        vi.stubEnv('TELEGRAM_BOT_TOKEN', 'bot-token');
        vi.stubEnv('TELEGRAM_CHAT_ID', '12345');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
        vi.stubGlobal('fetch', fetchMock);
        tickets = insertQuery({ id: ticketId });
        messages = insertQuery(savedMessage);
        mocks.createClient.mockReturnValue({
            auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: userId } }, error: null }) },
            from: vi.fn((table) => ({ support_tickets: tickets, support_messages: messages })[table]),
        });
        request = { method: 'POST', headers: { authorization: 'Bearer user-token' }, body: { message: `  ${savedMessage.text}  ` } };
        response = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(), end: vi.fn() };
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('answers web and native preflight requests with CORS headers', async () => {
        await handler({ method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } }, response);
        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*');
        expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Methods', 'POST, OPTIONS');
        expect(response.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        expect(mocks.createClient).not.toHaveBeenCalled();
    });

    it('saves with the existing columns as the signed-in user, then forwards escaped Markdown to Telegram', async () => {
        await handler(request, response);
        expect(mocks.createClient).toHaveBeenCalledWith('https://example.supabase.co', 'anon-key', expect.objectContaining({
            global: { headers: { Authorization: 'Bearer user-token' } },
        }));
        expect(tickets.insert).toHaveBeenCalledWith({ user_id: userId });
        expect(messages.insert).toHaveBeenCalledWith({ ticket_id: ticketId, chat_id: null, sender_id: userId, text: savedMessage.text, content: savedMessage.text });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.telegram.org/botbot-token/sendMessage');
        const payload = JSON.parse(init.body);
        expect(payload).toMatchObject({ chat_id: '12345', parse_mode: 'Markdown' });
        expect(payload.text).toContain('🔮 *CRYSTAL BALL SUPPORT REQUEST*\n\n💬 *Message:* Where is my \\*order\\_1\\* \\[deck]?\n');
        expect(payload.text).toContain(`\n👤 *User ID:* ${userId}\n⏰ *Time:* `);
        expect(payload.text).toMatch(/1 July 2026 at 13:00:00 BST$/);
        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.json).toHaveBeenCalledWith({ ticketId, message: savedMessage });
    });

    it('reuses an existing ticket instead of creating another', async () => {
        request.body.ticketId = ticketId;
        await handler(request, response);
        expect(tickets.insert).not.toHaveBeenCalled();
        expect(messages.insert).toHaveBeenCalledWith(expect.objectContaining({ ticket_id: ticketId }));
    });

    it('still confirms the saved ticket when Telegram fails', async () => {
        fetchMock.mockRejectedValue(new Error('Telegram down'));
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(200);
        expect(response.json).toHaveBeenCalledWith({ ticketId, message: savedMessage });
    });

    it('does not notify Telegram when the Supabase insert fails', async () => {
        messages.single.mockResolvedValue({ data: null, error: { message: 'RLS' } });
        await handler(request, response);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(response.status).toHaveBeenCalledWith(500);
    });

    it('requires a signed-in user', async () => {
        request.headers = {};
        await handler(request, response);
        expect(response.status).toHaveBeenCalledWith(401);
        expect(mocks.createClient).not.toHaveBeenCalled();
    });

    it('is reachable through the combined community endpoint and rejects unknown actions', async () => {
        await communityHandler({ ...request, query: { action: 'support' } }, response);
        expect(response.json).toHaveBeenCalledWith({ ticketId, message: savedMessage });

        response.status.mockClear();
        await communityHandler({ ...request, query: { action: 'unknown' } }, response);
        expect(response.status).toHaveBeenCalledWith(400);
    });
});
