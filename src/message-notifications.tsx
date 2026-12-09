import React from 'react';
import { getSupabaseSession, supabase } from './lib/supabase';
import { conversationPath, type MessageAlert } from './lib/message-notifications';
import { setNativeMessageBadge, startNativePush } from './lib/native-push';

const UnreadCount = React.createContext(0);

export const MessageNavLink: React.FC<{ className?: string; children: React.ReactNode }> = ({ className, children }) => {
    const count = React.useContext(UnreadCount);
    return <a className={`message-nav-link ${className || ''}`} href="/messages" aria-label={count ? `Messages, ${count} unread` : 'Messages'}>
        {children}{count > 0 && <span className="message-unread-badge" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
    </a>;
};

export const MessageNotifications: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [userId, setUserId] = React.useState<string | null>(null);
    const [count, setCount] = React.useState(0);
    const [toast, setToast] = React.useState<{ chatId: string; text: string } | null>(null);
    const [status, setStatus] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (!supabase) return;
        let active = true;
        const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
            if (active) setUserId(session?.user.id || null);
        });
        void getSupabaseSession().then((session) => {
            if (active) setUserId(session?.user.id || null);
        }).catch((error: unknown) => { if (active) setStatus(error instanceof Error ? error.message : 'Unable to start message alerts.'); });
        return () => { active = false; subscription.unsubscribe(); };
    }, []);

    React.useEffect(() => {
        setCount(0);
        setToast(null);
        setStatus(null);
        if (!supabase || !userId) {
            setNativeMessageBadge(0);
            return;
        }
        const client = supabase;
        let active = true;
        let refreshVersion = 0;
        let previousUnread: number | null = null;
        const seen = new Set<string>();
        const reportError = (error: unknown) => {
            console.error('[arkana:message-notifications]', error);
            if (active) setStatus(error instanceof Error ? error.message : String(error));
        };
        const refresh = async () => {
            const version = ++refreshVersion;
            const { count: unread, error } = await client.from('message_notifications')
                .select('id', { count: 'exact', head: true }).eq('recipient_id', userId).is('read_at', null);
            if (error) throw new Error(error.message || 'Unable to load unread messages.');
            if (active && version === refreshVersion) {
                setCount(unread || 0);
                setNativeMessageBadge(unread || 0);
                const hasNewUnread = previousUnread !== null && (unread || 0) > previousUnread;
                previousUnread = unread || 0;
                if (hasNewUnread) {
                    const { data: latest, error: latestError } = await client.from('message_notifications')
                        .select('id, chat_id, message_id, recipient_id, read_at')
                        .eq('recipient_id', userId).is('read_at', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
                    if (latestError) throw new Error(latestError.message || 'Unable to load new-message alerts.');
                    if (latest) await receive(latest);
                }
            }
        };
        const receive = async (alert: MessageAlert) => {
            if (alert.recipient_id !== userId || seen.has(alert.id)) return;
            seen.add(alert.id);
            if (seen.size > 500) {
                const oldest = seen.values().next().value;
                if (oldest) seen.delete(oldest);
            }
            await refresh();
            if (alert.read_at) return;
            const { data, error } = await client.from('messages').select('text').eq('id', alert.message_id).single();
            if (error) throw new Error(error.message || 'Unable to load the new message.');
            if (active) setToast({ chatId: alert.chat_id, text: data.text?.slice(0, 120) || 'You have a new message.' });
        };
        const safeRefresh = () => { void refresh().catch(reportError); };
        const channel = client.channel(`message-alerts:${userId}`)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_notifications', filter: `recipient_id=eq.${userId}` },
                (payload) => { void receive(payload.new as MessageAlert).catch(reportError); })
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'message_notifications', filter: `recipient_id=eq.${userId}` }, safeRefresh);
        void getSupabaseSession().then(async (session) => {
            if (!active || session?.user.id !== userId) return;
            await client.realtime.setAuth(session.access_token);
            if (!active) return;
            channel.subscribe((state) => {
                if (state === 'SUBSCRIBED') {
                    setStatus((current) => current?.startsWith('Live message alerts disconnected') ? null : current);
                    safeRefresh();
                }
                if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') reportError('Live message alerts disconnected. Retrying; unread counts refresh automatically.');
            });
        }).catch(reportError);
        const visibleRefresh = () => { if (document.visibilityState === 'visible') safeRefresh(); };
        window.addEventListener('focus', safeRefresh);
        window.addEventListener('online', safeRefresh);
        window.addEventListener('arkana:messages-read', safeRefresh);
        document.addEventListener('visibilitychange', visibleRefresh);
        const interval = window.setInterval(visibleRefresh, 30000);
        safeRefresh();
        const pushAbort = new AbortController();
        const pushCleanup = startNativePush(userId, reportError, safeRefresh, pushAbort.signal).catch((error: unknown) => {
            reportError(error);
            return async () => {};
        });
        return () => {
            active = false;
            pushAbort.abort();
            window.clearInterval(interval);
            window.removeEventListener('focus', safeRefresh);
            window.removeEventListener('online', safeRefresh);
            window.removeEventListener('arkana:messages-read', safeRefresh);
            document.removeEventListener('visibilitychange', visibleRefresh);
            void client.removeChannel(channel);
            void pushCleanup.then((cleanup) => cleanup()).catch((error: unknown) => console.error('[arkana:push-cleanup]', error));
        };
    }, [userId]);

    React.useEffect(() => {
        if (!toast) return;
        const timer = window.setTimeout(() => setToast(null), 8000);
        return () => window.clearTimeout(timer);
    }, [toast]);

    return <UnreadCount.Provider value={count}>
        {children}
        {toast && <aside className="message-toast" role="status" aria-live="polite">
            <a href={conversationPath(toast.chatId) || '/messages'}><strong>New message</strong><span>{toast.text}</span><span>Tap to reply</span></a>
            <button type="button" onClick={() => setToast(null)} aria-label="Dismiss message notification">×</button>
        </aside>}
        {status && <aside className="message-notification-status" role="alert">
            <span>{status}</span><button type="button" onClick={() => setStatus(null)} aria-label="Dismiss notification status">×</button>
        </aside>}
    </UnreadCount.Provider>;
};
