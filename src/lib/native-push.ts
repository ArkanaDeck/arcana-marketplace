import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { getSupabaseSession, supabase } from './supabase';
import { conversationPath } from './message-notifications';

const TOKEN_KEY = 'arkana:push-token';
let registrationGeneration = 0;
let pendingRegistration: Promise<void> = Promise.resolve();

export function setNativeMessageBadge(count: number): void {
    if (!Capacitor.isNativePlatform()) return;
    (window as Window & {
        webkit?: { messageHandlers?: { arkCardsSession?: { postMessage: (value: { unreadCount: number }) => void } } };
    }).webkit?.messageHandlers?.arkCardsSession?.postMessage({ unreadCount: count });
}

export async function startNativePush(userId: string, onError: (message: string) => void, onReceived: () => void, signal: AbortSignal): Promise<() => Promise<void>> {
    if (Capacitor.getPlatform() !== 'ios') return async () => {};
    const generation = ++registrationGeneration;
    let active = true;
    const listeners: PluginListenerHandle[] = [];
    const abort = () => { active = false; };
    signal.addEventListener('abort', abort, { once: true });
    try {
        listeners.push(await PushNotifications.addListener('registration', (token) => {
            pendingRegistration = (async () => {
                const session = await getSupabaseSession();
                if (!active || signal.aborted || generation !== registrationGeneration || session?.user.id !== userId || !supabase) return;
                const environment = (window as Window & { arkCardsPushEnvironment?: string }).arkCardsPushEnvironment;
                if (environment !== 'sandbox' && environment !== 'production') throw new Error('Rebuild the iOS app to enable push registration.');
                const { error } = await supabase.rpc('register_push_token', { p_token: token.value, p_environment: environment });
                if (error) throw new Error(error.message || 'Unable to save push registration.');
                localStorage.setItem(TOKEN_KEY, token.value);
            })().catch((error: unknown) => onError(error instanceof Error ? error.message : 'Unable to register push notifications.'));
        }));
        listeners.push(await PushNotifications.addListener('registrationError', (error) => onError(`Push registration failed: ${error.error}`)));
        listeners.push(await PushNotifications.addListener('pushNotificationReceived', onReceived));
        listeners.push(await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
            const path = conversationPath(notification.data?.chatId);
            if (path) window.location.assign(path);
            else onError('This notification has an invalid conversation link. Open Messages to reply.');
        }));
        if (signal.aborted) return async () => { await Promise.all(listeners.map((listener) => listener.remove())); };
        let permission = await PushNotifications.checkPermissions();
        if (permission.receive === 'prompt' || permission.receive === 'prompt-with-rationale') {
            permission = await PushNotifications.requestPermissions();
        }
        if (active && permission.receive === 'granted') await PushNotifications.register();
        else if (active) onError('iOS push is disabled. New-message email alerts remain available.');
    } catch (error) {
        active = false;
        signal.removeEventListener('abort', abort);
        await Promise.all(listeners.map((listener) => listener.remove()));
        throw error;
    }
    return async () => {
        active = false;
        signal.removeEventListener('abort', abort);
        await Promise.all(listeners.map((listener) => listener.remove()));
    };
}

export async function unregisterNativePush(): Promise<void> {
    if (Capacitor.getPlatform() !== 'ios') return;
    registrationGeneration++;
    await pendingRegistration;
    const token = localStorage.getItem(TOKEN_KEY);
    if (token) {
        if (!supabase) throw new Error('Supabase is not configured.');
        const { error } = await supabase.from('push_tokens').delete().eq('token', token);
        if (error) throw new Error(error.message || 'Unable to remove this device from push notifications.');
        localStorage.removeItem(TOKEN_KEY);
    }
    await PushNotifications.unregister();
    setNativeMessageBadge(0);
}
