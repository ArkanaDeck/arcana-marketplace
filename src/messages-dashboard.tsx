import React from 'react';
import { getSupabaseSession, supabase } from './lib/supabase';
import { formatChatMessage, isListingOpeningMessage } from './lib/dashboard-chat';
import { CommunitySafetyActions } from './community-safety-actions';
import { maskWebLinksAndEmails } from './utils/urlFilter';
import { ScreenToolbar } from './native-screen-shell';
import { markConversationRead, mergeMessages } from './lib/message-notifications';

type DashboardMessage = { id: string; chat_id: string; sender_id: string; text: string | null; created_at: string };

export const MessagesDashboard: React.FC<{ chatId: string; onBack: () => void; isNativeApp: boolean }> = ({ chatId, onBack, isNativeApp }) => {
    const [messages, setMessages] = React.useState<DashboardMessage[]>([]);
    const draftStorageKey = `arkana-message-draft:${chatId}`;
    const [messageText, setMessageText] = React.useState(() => {
        try { return window.sessionStorage.getItem(draftStorageKey) || ''; } catch { return ''; }
    });
    const [isSending, setIsSending] = React.useState(false);
    const [status, setStatus] = React.useState<string | null>(null);
    const [otherUserId, setOtherUserId] = React.useState<string | null>(null);
    const [currentUserId, setCurrentUserId] = React.useState<string | null>(null);
    const messagesEndRef = React.useRef<HTMLDivElement | null>(null);
    const acknowledgedMessages = React.useRef(new Set<string>());

    React.useEffect(() => {
        try {
            if (messageText) window.sessionStorage.setItem(draftStorageKey, messageText);
            else window.sessionStorage.removeItem(draftStorageKey);
        } catch {
            // Keep the in-memory draft when browser storage is unavailable.
        }
    }, [draftStorageKey, messageText]);

    React.useEffect(() => {
        if (!supabase || !chatId) return;
        const client = supabase;
        let mounted = true;
        const reportError = (error: unknown) => {
            if (mounted) setStatus(error instanceof Error ? error.message : 'Unable to load messages.');
        };
        const loadMessages = async () => {
            const loaded: DashboardMessage[] = [];
            for (let offset = 0; ; offset += 500) {
                const { data, error } = await client.from('messages').select('id, chat_id, sender_id, text, created_at')
                    .eq('chat_id', chatId).order('created_at', { ascending: true }).order('id').range(offset, offset + 499);
                if (!mounted) return;
                if (error) throw new Error(error.message || 'Unable to load messages.');
                loaded.push(...(data || []));
                if (!data || data.length < 500) break;
            }
            if (mounted) setMessages((current) => mergeMessages(current, loaded));
        };
        const refresh = () => {
            if (document.visibilityState === 'visible') void loadMessages().catch(reportError);
        };
        const channel = client.channel(`public:messages:${chatId}`)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `chat_id=eq.${chatId}` }, (payload) => {
                if (!mounted) return;
                setMessages((current) => mergeMessages(current, [payload.new as DashboardMessage]));
            });
        void (async () => {
            const session = await getSupabaseSession();
            if (!session?.user) throw new Error('Sign in to view this conversation.');
            await client.realtime.setAuth(session.access_token);
            const { data, error } = await client.from('chats').select('buyer_id, seller_id').eq('id', chatId).maybeSingle();
            if (!mounted) return;
            if (error) throw new Error(error.message || 'Unable to load this conversation.');
            if (!data) throw new Error('Conversation unavailable.');
            setCurrentUserId(session.user.id);
            setOtherUserId(data.buyer_id === session.user.id ? data.seller_id : data.buyer_id);
            channel.subscribe((state) => {
                if (state === 'SUBSCRIBED') {
                    setStatus((current) => current === 'Live chat disconnected. Retrying automatically.' ? null : current);
                    refresh();
                }
                if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') reportError(new Error('Live chat disconnected. Retrying automatically.'));
            });
            await loadMessages();
        })().catch(reportError);
        window.addEventListener('focus', refresh);
        window.addEventListener('online', refresh);
        document.addEventListener('visibilitychange', refresh);
        const interval = window.setInterval(refresh, 15000);
        return () => {
            mounted = false;
            window.clearInterval(interval);
            window.removeEventListener('focus', refresh);
            window.removeEventListener('online', refresh);
            document.removeEventListener('visibilitychange', refresh);
            void client.removeChannel(channel);
        };
    }, [chatId]);

    React.useEffect(() => {
        if (!currentUserId) return;
        const displayedIds = messages.filter((message) => message.sender_id !== currentUserId && !acknowledgedMessages.current.has(message.id)).map((message) => message.id);
        if (!displayedIds.length) return;
        const markRead = () => {
            if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
            void markConversationRead(chatId, displayedIds).then(() => {
                displayedIds.forEach((id) => acknowledgedMessages.current.add(id));
            }).catch((error: unknown) => {
                setStatus(error instanceof Error ? error.message : 'Unable to update unread messages.');
            });
        };
        markRead();
        window.addEventListener('focus', markRead);
        document.addEventListener('visibilitychange', markRead);
        return () => {
            window.removeEventListener('focus', markRead);
            document.removeEventListener('visibilitychange', markRead);
        };
    }, [chatId, currentUserId, messages]);

    React.useEffect(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, [messages.length]);

    const sendMessage = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!supabase || !messageText.trim() || isSending) return;
        const text = maskWebLinksAndEmails(messageText.trim());
        setIsSending(true);
        setStatus(null);
        try {
            const session = await getSupabaseSession();
            if (!session?.user) throw new Error('Sign in to send a message.');
            const { data, error } = await supabase.from('messages').insert({ chat_id: chatId, sender_id: session.user.id, text }).select('id, chat_id, sender_id, text, created_at').single();
            if (error || !data) throw new Error(error?.message || 'Unable to send message.');
            setMessages((current) => mergeMessages(current, [data as DashboardMessage]));
            setMessageText('');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to send message.');
        } finally {
            setIsSending(false);
        }
    };

    return <section className="messages-dashboard" aria-label="Chat messages">
        <ScreenToolbar isNativeApp={isNativeApp} className="messages-dashboard__toolbar" actions={<CommunitySafetyActions targetType="chat" targetId={chatId} targetLabel="this user" blockedUserId={otherUserId || undefined} reportContext={`Conversation ID: ${chatId}`} onBlocked={() => setMessages([])} />}>
            <button type="button" className="messages-dashboard__back-button" onClick={onBack} aria-label="Back to Marketplace">
                <span aria-hidden="true">&lt;</span>
                <span>Back</span>
            </button>
            <h1>Messages</h1>
        </ScreenToolbar>
        <div className="seller-chat-messages" aria-live="polite">
            {messages.filter((message, index, allMessages) => !isListingOpeningMessage(message.text || '') || allMessages.findIndex((candidate) => isListingOpeningMessage(candidate.text || '')) === index).map((message) => <p key={message.id} style={{ whiteSpace: 'pre-line' }}>{formatChatMessage(message.text || '')}</p>)}
            <div ref={messagesEndRef} aria-hidden="true" />
        </div>
        {status && <p className="account-status" role="alert">{status}</p>}
        <form className="seller-chat-panel" onSubmit={sendMessage}>
            <input value={messageText} onChange={(event) => setMessageText(event.target.value)} placeholder="Write a message" maxLength={2000} required />
            <button type="submit" disabled={isSending}>{isSending ? 'Sending...' : 'Send'}</button>
        </form>
    </section>;
};
