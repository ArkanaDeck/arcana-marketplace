import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { MessageAlert } from './message-notifications';

export const MESSAGE_ALERT_DISCONNECTED = 'Live message alerts disconnected. Retrying; unread counts refresh automatically.';

let nextSubscriptionId = 0;

export function startMessageAlertRealtime(client: SupabaseClient, userId: string, {
    receive,
    refresh,
    showDisconnect,
}: {
    receive: (alert: MessageAlert) => void;
    refresh: () => void;
    showDisconnect: (show: boolean) => void;
}) {
    const filter = { schema: 'public', table: 'message_notifications', filter: `recipient_id=eq.${userId}` };
    const topic = `message-alerts:${userId}:${++nextSubscriptionId}`;
    let active = true;
    let connecting = false;
    let removing = false;
    let channel: RealtimeChannel | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const visible = () => document.visibilityState === 'visible';
    const showOnThisPage = () => visible() && /^\/(?:app\/)?messages\/?$/.test(window.location.pathname);
    const logError = (error: unknown) => console.error('[arkana:message-alert-realtime]', error);
    const registeredChannel = () => client.getChannels().find((item) => item.topic === `realtime:${topic}`);

    const clearDisconnect = () => {
        clearTimeout(graceTimer);
        graceTimer = undefined;
        showDisconnect(false);
    };
    const startGrace = () => {
        if (graceTimer !== undefined || !showOnThisPage()) return;
        graceTimer = setTimeout(() => {
            if (active && showOnThisPage()) showDisconnect(true);
        }, 8000);
    };
    const retry = () => {
        startGrace();
        if (!visible() || retryTimer !== undefined) return;
        retryTimer = setTimeout(() => {
            retryTimer = undefined;
            void connect();
        }, 5000);
    };
    const removeChannel = async (previous: RealtimeChannel) => {
        removing = true;
        try {
            const status = await client.removeChannel(previous);
            if (status !== 'ok') logError(`Unable to cleanly close message alert channel: ${status}`);
            if (registeredChannel() === previous) throw new Error('Message alert channel is still registered after removal.');
        } finally {
            removing = false;
        }
    };
    const connect = async () => {
        if (!active || connecting) return;
        connecting = true;
        clearTimeout(retryTimer);
        retryTimer = undefined;
        startGrace();
        try {
            const { data: { session }, error } = await client.auth.getSession();
            if (error) throw error;
            if (!active) return;
            const previous = registeredChannel();
            channel = undefined;
            if (previous) await removeChannel(previous);
            if (!active) return;
            if (session?.user.id !== userId) {
                clearDisconnect();
                return;
            }
            await client.realtime.setAuth(session.access_token);
            if (!active) return;
            const next = client.channel(topic);
            channel = next;
            next.on('postgres_changes', { ...filter, event: 'INSERT' }, (payload) => {
                if (active && channel === next) receive(payload.new as MessageAlert);
            }).on('postgres_changes', { ...filter, event: 'UPDATE' }, () => {
                if (active && channel === next) refresh();
            }).subscribe((state, error) => {
                if (!active || channel !== next) return;
                if (state === 'SUBSCRIBED') {
                    clearTimeout(retryTimer);
                    retryTimer = undefined;
                    clearDisconnect();
                    refresh();
                } else {
                    logError(error ?? state);
                    retry();
                }
            });
        } catch (error) {
            logError(error);
            if (active) retry();
        } finally {
            connecting = false;
        }
    };
    const resume = () => {
        refresh();
        void connect();
    };
    const visibilityChanged = () => {
        if (visible()) {
            resume();
        } else {
            clearTimeout(retryTimer);
            retryTimer = undefined;
            clearDisconnect();
        }
    };

    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', visibilityChanged);
    void connect();
    return () => {
        active = false;
        window.removeEventListener('online', resume);
        document.removeEventListener('visibilitychange', visibilityChanged);
        clearTimeout(retryTimer);
        clearTimeout(graceTimer);
        const previous = registeredChannel();
        if (previous && !removing) void removeChannel(previous).catch(logError);
    };
}
