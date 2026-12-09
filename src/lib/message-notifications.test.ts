import { afterEach, describe, expect, it, vi } from 'vitest';
import { isValidListingPrice } from './listing-price';
import { conversationPath, markConversationRead, mergeMessages } from './message-notifications';
import { buildMessageEmail, createApnsJwt, sendApplePush, sendMessageEmailViaGateway } from '../../supabase/functions/notify-new-message/delivery';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./supabase', () => ({ supabase: { rpc: mocks.rpc } }));
afterEach(() => vi.unstubAllGlobals());

describe('giveaway and paid listing price validation', () => {
    it('accepts zero for free and swap listings, but not sale listings', () => {
        expect(isValidListingPrice(Number('0.00'), 'free')).toBe(true);
        expect(isValidListingPrice(0, 'swap')).toBe(true);
        expect(isValidListingPrice(0, 'sale')).toBe(false);
        expect(isValidListingPrice(8.5, 'sale')).toBe(true);
        expect(isValidListingPrice(8.5, 'free')).toBe(false);
    });
    it.each([NaN, Infinity, -1])('rejects invalid price %s', (price) => {
        expect(isValidListingPrice(price, 'sale')).toBe(false);
        expect(isValidListingPrice(price, 'free')).toBe(false);
    });
});

const chatId = '12345678-1234-1234-1234-123456789abc';
describe('message reconciliation and acknowledgement', () => {
    it('merges fetch, send, and realtime deliveries without losing or duplicating messages', () => {
        const first = { id: 'a', created_at: '2026-12-01T10:00:00Z' };
        const second = { id: 'b', created_at: '2026-12-01T10:01:00Z' };
        expect(mergeMessages([second], [first, second])).toEqual([first, second]);
    });
    it('only routes trusted UUID conversation IDs', () => {
        expect(conversationPath(chatId)).toBe(`/messages?chatId=${chatId}`);
        expect(conversationPath('https://evil.example')).toBeNull();
        expect(conversationPath(undefined)).toBeNull();
    });
    it('acknowledges through the authorized RPC and notifies all badges', async () => {
        const dispatchEvent = vi.fn();
        vi.stubGlobal('window', { dispatchEvent });
        mocks.rpc.mockResolvedValue({ error: null });
        await markConversationRead(chatId, ['message-1']);
        expect(mocks.rpc).toHaveBeenLastCalledWith('mark_chat_read', { p_chat_id: chatId, p_message_ids: ['message-1'] });
        expect(dispatchEvent.mock.calls[0][0].type).toBe('arkana:messages-read');
    });
    it('surfaces acknowledgement failures instead of clearing badges', async () => {
        mocks.rpc.mockResolvedValue({ error: { message: 'Not a participant.' } });
        await expect(markConversationRead(chatId, ['message-1'])).rejects.toThrow('Not a participant.');
    });
    it('batches exact displayed IDs without a timestamp watermark or dropping long histories', async () => {
        mocks.rpc.mockReset().mockResolvedValue({ error: null });
        vi.stubGlobal('window', { dispatchEvent: vi.fn() });
        const ids = Array.from({ length: 501 }, (_, index) => `message-${index}`);
        await markConversationRead(chatId, ids);
        expect(mocks.rpc).toHaveBeenCalledTimes(2);
        expect(mocks.rpc.mock.calls.map(([, args]) => args.p_message_ids).flat()).toEqual(ids);
    });
});

const details = { senderName: '<Buyer>', listingTitle: 'Tarot & Oracle', preview: '<img src=x onerror=alert(1)>', chatId };
describe('server notification delivery', () => {
    it('escapes untrusted email text and includes an exact reply link', () => {
        const email = buildMessageEmail(details);
        expect(email.html).toContain('&lt;Buyer&gt;');
        expect(email.html).toContain('Tarot &amp; Oracle');
        expect(email.html).not.toContain('<img');
        expect(email.text).toContain(`https://arkcards.com/messages?chatId=${chatId}`);
    });
    it('authenticates the existing email gateway without sending a client-selected recipient', async () => {
        const request = vi.fn().mockResolvedValue(new Response('{}'));
        await sendMessageEmailViaGateway('server-token', 'job-1', details, request);
        expect(request.mock.calls[0][0]).toBe('https://arkcards.com/api/community?action=new-message-email');
        const options = request.mock.calls[0][1];
        expect(options.headers.Authorization).toBe('Bearer server-token');
        expect(JSON.parse(options.body)).toEqual({ notificationId: 'job-1', content: buildMessageEmail(details) });
    });
    it('preserves gateway failures for durable retries', async () => {
        await expect(sendMessageEmailViaGateway('key', 'job', details, vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 }))))
            .rejects.toThrow('Message email gateway failed (503)');
    });
    it('sends an iOS alert, sound, exact unread badge and conversation ID to the correct environment', async () => {
        const request = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
        await sendApplePush({ token: 'device', jwt: 'jwt', topic: 'com.arkcards.app', sandbox: true, badge: 7, messageId: chatId, details }, request);
        expect(request.mock.calls[0][0]).toBe('https://api.sandbox.push.apple.com/3/device/device');
        const options = request.mock.calls[0][1];
        expect(options.headers['apns-topic']).toBe('com.arkcards.app');
        expect(JSON.parse(options.body)).toMatchObject({ aps: { sound: 'default', badge: 7, alert: { title: '<Buyer>' } }, chatId });
    });
    it('distinguishes dead device registrations from retryable APNs failures', async () => {
        const options = { token: 'device', jwt: 'jwt', topic: 'com.arkcards.app', sandbox: false, badge: 1, messageId: chatId, details };
        expect(await sendApplePush(options, vi.fn().mockResolvedValue(new Response('{}', { status: 410 })))).toBe('invalid-token');
        await expect(sendApplePush(options, vi.fn().mockResolvedValue(new Response('unavailable', { status: 503 })))).rejects.toThrow('APNs message failed (503)');
    });
    it('creates a verifiable ES256 APNs authentication token', async () => {
        const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey));
        const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----`;
        const jwt = await createApnsJwt('TEAM', 'KEY', pem);
        const [header, payload, signature] = jwt.split('.');
        expect(JSON.parse(atob(header))).toEqual({ alg: 'ES256', kid: 'KEY' });
        expect(JSON.parse(atob(payload)).iss).toBe('TEAM');
        const bytes = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
        expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, keys.publicKey, bytes, new TextEncoder().encode(`${header}.${payload}`))).toBe(true);
    });
});
