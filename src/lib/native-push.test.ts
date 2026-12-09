import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    platform: 'ios', listeners: new Map<string, (event: never) => void>(), rpc: vi.fn(),
    session: vi.fn(), register: vi.fn(), unregister: vi.fn(), permissions: vi.fn(), request: vi.fn(),
    remove: vi.fn(), delete: vi.fn(), eq: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => mocks.platform, isNativePlatform: () => mocks.platform === 'ios' } }));
vi.mock('@capacitor/push-notifications', () => ({
    PushNotifications: {
        addListener: vi.fn(async (name: string, callback: (event: never) => void) => {
            mocks.listeners.set(name, callback);
            return { remove: mocks.remove };
        }),
        checkPermissions: mocks.permissions, requestPermissions: mocks.request,
        register: mocks.register, unregister: mocks.unregister,
    },
}));
vi.mock('./supabase', () => ({
    getSupabaseSession: mocks.session,
    supabase: { rpc: mocks.rpc, from: () => ({ delete: mocks.delete }) },
}));
import { startNativePush, unregisterNativePush } from './native-push';

beforeEach(() => {
    vi.clearAllMocks();
    mocks.listeners.clear();
    mocks.platform = 'ios';
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
    vi.stubGlobal('window', { arkCardsPushEnvironment: 'production', location: { assign: vi.fn() } });
    mocks.permissions.mockResolvedValue({ receive: 'granted' });
    mocks.session.mockResolvedValue({ user: { id: 'user-1' } });
    mocks.rpc.mockResolvedValue({ error: null });
    mocks.delete.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockResolvedValue({ error: null });
});

async function emit(name: string, value: unknown) {
    mocks.listeners.get(name)?.(value as never);
    await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('native push lifecycle', () => {
    it('saves a registered APNs token against the signed-in user and native build environment', async () => {
        const cleanup = await startNativePush('user-1', vi.fn(), vi.fn(), new AbortController().signal);
        await emit('registration', { value: 'token' });
        expect(mocks.rpc).toHaveBeenCalledWith('register_push_token', { p_token: 'token', p_environment: 'production' });
        expect(mocks.register).toHaveBeenCalledOnce();
        await cleanup();
        expect(mocks.remove).toHaveBeenCalledTimes(4);
    });
    it('does not request APNs registration when permissions are denied', async () => {
        mocks.permissions.mockResolvedValue({ receive: 'denied' });
        const error = vi.fn();
        const cleanup = await startNativePush('user-1', error, vi.fn(), new AbortController().signal);
        expect(mocks.register).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(expect.stringContaining('push is disabled'));
        await cleanup();
    });
    it('does not save a token after an account switch or effect cancellation', async () => {
        const controller = new AbortController();
        const cleanup = await startNativePush('user-1', vi.fn(), vi.fn(), controller.signal);
        mocks.session.mockResolvedValue({ user: { id: 'user-2' } });
        await emit('registration', { value: 'token' });
        controller.abort();
        mocks.session.mockResolvedValue({ user: { id: 'user-1' } });
        await emit('registration', { value: 'token' });
        expect(mocks.rpc).not.toHaveBeenCalled();
        await cleanup();
    });
    it('opens only the exact validated conversation on tap', async () => {
        const cleanup = await startNativePush('user-1', vi.fn(), vi.fn(), new AbortController().signal);
        const chatId = '12345678-1234-1234-1234-123456789abc';
        await emit('pushNotificationActionPerformed', { notification: { data: { chatId } } });
        expect(window.location.assign).toHaveBeenCalledWith(`/messages?chatId=${chatId}`);
        await cleanup();
    });
    it('removes this device registration before signing out', async () => {
        const cleanup = await startNativePush('user-1', vi.fn(), vi.fn(), new AbortController().signal);
        await emit('registration', { value: 'token' });
        await unregisterNativePush();
        expect(mocks.eq).toHaveBeenCalledWith('token', 'token');
        expect(mocks.unregister).toHaveBeenCalledOnce();
        await cleanup();
    });
    it('does not load native registration on the web', async () => {
        mocks.platform = 'web';
        await startNativePush('user-1', vi.fn(), vi.fn(), new AbortController().signal);
        expect(mocks.permissions).not.toHaveBeenCalled();
    });
});
