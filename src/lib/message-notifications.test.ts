import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient, REALTIME_SUBSCRIBE_STATES, type RealtimeChannel, type Session } from '@supabase/supabase-js';
import { isValidListingPrice } from './listing-price';
import { startMessageAlertRealtime } from './message-alert-realtime';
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

describe('message alert reconnects', () => {
    const { SUBSCRIBED, CHANNEL_ERROR, CLOSED, TIMED_OUT } = REALTIME_SUBSCRIBE_STATES;
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    function setup(pathname = '/messages') {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const client = createClient('https://example.test', 'test-key', {
            auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        });
        const session: Session = {
            access_token: 'initial-token', refresh_token: 'refresh', expires_in: 3600, token_type: 'bearer',
            user: { id: 'recipient', aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
        };
        const getSession = vi.spyOn(client.auth, 'getSession').mockResolvedValue({ data: { session }, error: null });
        const setAuth = vi.spyOn(client.realtime, 'setAuth').mockResolvedValue();
        const removeChannel = vi.spyOn(client, 'removeChannel');
        const callbacks: NonNullable<Parameters<RealtimeChannel['subscribe']>[0]>[] = [];
        const createChannel = client.channel.bind(client);
        const channel = vi.spyOn(client, 'channel').mockImplementation((topic) => {
            const result = createChannel(topic);
            vi.spyOn(result, 'subscribe').mockImplementation((callback) => {
                if (callback) callbacks.push(callback);
                return result;
            });
            return result;
        });
        const page = Object.assign(new EventTarget(), { location: { pathname } });
        const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
        vi.stubGlobal('window', page);
        vi.stubGlobal('document', doc);
        const showDisconnect = vi.fn();
        const refresh = vi.fn();
        const stop = startMessageAlertRealtime(client, 'recipient', { receive: vi.fn(), refresh, showDisconnect });
        return { client, getSession, session, setAuth, removeChannel, channel, callbacks, page, doc, showDisconnect, refresh, stop };
    }

    it('sets fresh auth before joining on foreground and online, and replaces the old channel', async () => {
        const { client, getSession, session, setAuth, removeChannel, channel, callbacks, page, doc, refresh, stop } = setup();
        await vi.advanceTimersByTimeAsync(0);
        expect(setAuth).toHaveBeenLastCalledWith('initial-token');
        expect(setAuth.mock.invocationCallOrder[0]).toBeLessThan(channel.mock.invocationCallOrder[0]);
        callbacks[0](SUBSCRIBED);

        getSession.mockResolvedValue({ data: { session: { ...session, access_token: 'foreground-token' } }, error: null });
        doc.dispatchEvent(new Event('visibilitychange'));
        page.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
        expect(setAuth).toHaveBeenLastCalledWith('foreground-token');
        expect(removeChannel).toHaveBeenCalledTimes(1);
        expect(removeChannel.mock.invocationCallOrder[0]).toBeLessThan(channel.mock.invocationCallOrder[1]);
        expect(callbacks).toHaveLength(2);
        expect(client.getChannels()).toHaveLength(1);
        callbacks[1](SUBSCRIBED);
        expect(refresh).toHaveBeenCalled();

        getSession.mockResolvedValue({ data: { session: { ...session, access_token: 'online-token' } }, error: null });
        page.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
        expect(setAuth).toHaveBeenLastCalledWith('online-token');
        expect(client.getChannels()).toHaveLength(1);
        stop();
        await vi.advanceTimersByTimeAsync(0);
        page.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(8000);
        expect(client.getChannels()).toHaveLength(0);
        expect(getSession).toHaveBeenCalledTimes(3);
    });

    it('shows a persistent disconnect at eight seconds, but not a transient one', async () => {
        const { callbacks, showDisconnect, stop } = setup('/app/messages/');
        await vi.advanceTimersByTimeAsync(0);
        callbacks[0](SUBSCRIBED);
        callbacks[0](CHANNEL_ERROR);
        await vi.advanceTimersByTimeAsync(4000);
        callbacks[0](SUBSCRIBED);
        await vi.advanceTimersByTimeAsync(8000);
        expect(showDisconnect).not.toHaveBeenCalledWith(true);

        callbacks[0](CLOSED);
        await vi.advanceTimersByTimeAsync(7999);
        expect(showDisconnect).not.toHaveBeenCalledWith(true);
        await vi.advanceTimersByTimeAsync(1);
        expect(showDisconnect).toHaveBeenLastCalledWith(true);
        callbacks[1](SUBSCRIBED);
        expect(showDisconnect).toHaveBeenLastCalledWith(false);
        stop();
    });

    it.each([['/marketplace', 'visible'], ['/messages', 'hidden']])(
        'suppresses disconnect warnings on %s when %s',
        async (path, visibility) => {
            const { callbacks, doc, showDisconnect, stop } = setup(path);
            await vi.advanceTimersByTimeAsync(0);
            doc.visibilityState = visibility;
            doc.dispatchEvent(new Event('visibilitychange'));
            await vi.advanceTimersByTimeAsync(0);
            callbacks[callbacks.length - 1](TIMED_OUT);
            await vi.advanceTimersByTimeAsync(16000);
            expect(showDisconnect).not.toHaveBeenCalledWith(true);
            stop();
        },
    );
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
