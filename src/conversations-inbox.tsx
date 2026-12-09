import React from 'react';
import { INBOX_SIGN_IN_MESSAGE, loadDashboardConversations, type DashboardConversation } from './lib/dashboard-chat';
import { getSupabaseSession, supabase } from './lib/supabase';

export const ConversationsInbox: React.FC<{ onBack: () => void; isNativeApp: boolean }> = ({ onBack, isNativeApp }) => {
    const [conversations, setConversations] = React.useState<DashboardConversation[]>([]);
    const [loading, setLoading] = React.useState(true);
    const [status, setStatus] = React.useState<string | null>(null);
    const [refreshCount, setRefreshCount] = React.useState(0);

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setStatus(null);
        loadDashboardConversations()
            .then((items) => { if (!cancelled) setConversations(items); })
            .catch((error) => { if (!cancelled) setStatus(error instanceof Error ? error.message : 'Unable to load conversations.'); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [refreshCount]);

    React.useEffect(() => {
        const refresh = () => setRefreshCount((current) => current + 1);
        let active = true;
        window.addEventListener('focus', refresh);
        const channel = supabase?.channel('inbox:messages')
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, refresh);
        if (channel && supabase) {
            const client = supabase;
            void getSupabaseSession().then(async (session) => {
                if (!active || !session) return;
                await client.realtime.setAuth(session.access_token);
                if (active) channel.subscribe((state) => { if (state === 'SUBSCRIBED') refresh(); });
            }).catch((error: unknown) => { if (active) setStatus(error instanceof Error ? error.message : 'Unable to start live inbox updates.'); });
        }
        return () => {
            active = false;
            window.removeEventListener('focus', refresh);
            if (channel) void channel.unsubscribe();
        };
    }, []);

    return <section className="conversations-inbox" aria-label="Conversations">
        {!isNativeApp && <button type="button" className="account-text-btn" onClick={onBack}>Back to marketplace</button>}
        <header className="conversations-inbox__heading">
            <div>
                <h1>Messages</h1>
                <p>Your conversations with buyers and sellers.</p>
            </div>
            <button type="button" className="secondary-btn" disabled={loading} onClick={() => setRefreshCount((current) => current + 1)}>Refresh</button>
        </header>
        {loading && <p role="status">Loading conversations...</p>}
        {status && <div role="alert">
            <p className="account-status">{status}</p>
            {status === INBOX_SIGN_IN_MESSAGE && <a className="auth-link-btn" href="/login">Sign in</a>}
        </div>}
        {!loading && !status && (conversations.length === 0
            ? <div className="conversations-inbox__empty">
                <h2>No conversations yet</h2>
                <p>Chat with a seller about a deck, or find messages from your buyers here.</p>
                <button type="button" className="secondary-btn" onClick={onBack}>Browse decks</button>
            </div>
            : <ul className="conversations-inbox__list">
                {conversations.map((conversation) => <li key={conversation.id}>
                    <a className="conversation-row" href={`/messages?chatId=${encodeURIComponent(conversation.id)}`}>
                        {conversation.listingImage
                            ? <span className="conversation-row__image listing-image-frame"><img className="w-full h-full object-cover object-center mx-auto block" src={conversation.listingImage} alt="" loading="lazy" /></span>
                            : <span className="conversation-row__image conversation-row__placeholder listing-image-frame" aria-hidden="true">ARK</span>}
                        <div className="conversation-row__details">
                            <strong>{conversation.otherUserName}</strong>
                            <span className="conversation-row__listing">{conversation.listingTitle}</span>
                            <span className="conversation-row__preview">{conversation.latestMessage || 'No messages yet. Say hello!'}</span>
                            <time dateTime={conversation.updatedAt}>{new Date(conversation.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                        </div>
                        <span className="conversation-row__arrow" aria-hidden="true">&gt;</span>
                    </a>
                </li>)}
            </ul>)}
    </section>;
};
