import React from 'react';
import { loadSellerProfile, type PublicSeller } from './lib/seller-profile';
import { formatChatMessage, isListingOpeningMessage, openDashboardChat } from './lib/dashboard-chat';
import { saveDirectPaymentLink } from './lib/direct-payment';
import type { MarketplaceListing } from './lib/listings';
import { CommunitySafetyActions } from './community-safety-actions';
import { getSupabaseSession, supabase } from './lib/supabase';
import { DirectPaymentAction } from './direct-payment-action';
import { isIosApp } from './lib/app-store-purchase';
import { PremiumBadge } from './premium-badge';
import { maskWebLinksAndEmails } from './utils/urlFilter';
import { ScreenToolbar } from './native-screen-shell';

type SellerProfilePageProps = { sellerId: string; onBack: () => void; onEditProfile: () => void; onSignIn: () => void; isNativeApp: boolean };

type Message = { id: string; sender_id: string; chat_id: string; text: string; created_at: string };

export const SellerProfilePage: React.FC<SellerProfilePageProps> = ({ sellerId, onBack, onEditProfile, onSignIn, isNativeApp }) => {
    const [profile, setProfile] = React.useState<PublicSeller | null>(null);
    const [listings, setListings] = React.useState<MarketplaceListing[]>([]);
    const [roomId, setRoomId] = React.useState<string | null>(null);
    const [messages, setMessages] = React.useState<Message[]>([]);
    const [messageText, setMessageText] = React.useState('');
    const [status, setStatus] = React.useState<string | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [viewerId, setViewerId] = React.useState<string | null>(null);
    const [directPaymentLinkInput, setDirectPaymentLinkInput] = React.useState('');
    const [isEditingDirectPaymentLink, setIsEditingDirectPaymentLink] = React.useState(false);
    const [isSavingDirectPaymentLink, setIsSavingDirectPaymentLink] = React.useState(false);
    const [pendingInitialMessage, setPendingInitialMessage] = React.useState<string | null>(() => new URLSearchParams(window.location.search).get('initialMessage'));
    const [hasOpenedPendingChat, setHasOpenedPendingChat] = React.useState(false);
    const [isStartingChat, setIsStartingChat] = React.useState(false);
    const resolvedSellerId = profile?.id ?? sellerId;

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setStatus(null);
        setProfile(null);
        setListings([]);
        loadSellerProfile(sellerId)
            .then(({ profile: seller, listings: sellerListings }) => {
                if (cancelled) return;
                setProfile(seller);
                setListings(sellerListings);
                setDirectPaymentLinkInput(seller.direct_payment_link || '');
                setIsEditingDirectPaymentLink(false);
            })
            .catch((error) => {
                if (cancelled) return;
                console.error('[arkana:seller-profile] Failed to load seller profile:', error);
                setStatus(error instanceof Error ? error.message : 'Unable to load this profile.');
            })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [sellerId]);

    React.useEffect(() => {
        getSupabaseSession().then((session) => setViewerId(session?.user?.id || null)).catch(() => setViewerId(null));
    }, []);

    // Requirement 1 & 2: the seller viewing their own profile can edit and save direct_payment_link inline.
    const handleSaveDirectPaymentLink = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setIsSavingDirectPaymentLink(true);
        setStatus(null);
        try {
            await saveDirectPaymentLink(directPaymentLinkInput);
            setProfile((current) => current ? { ...current, direct_payment_link: directPaymentLinkInput.trim() || null } : current);
            setIsEditingDirectPaymentLink(false);
            setStatus('Payment link saved.');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to save your payment link.');
        } finally {
            setIsSavingDirectPaymentLink(false);
        }
    };


    React.useEffect(() => {
        if (!roomId) return;
        if (!supabase) return;
        const channel = supabase.channel(`chat:${roomId}`)
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `chat_id=eq.${roomId}` }, (payload) => {
                setMessages((current) => current.some((message) => message.id === payload.new.id) ? current : [...current, payload.new as Message]);
            })
            .subscribe();
        return () => { void channel?.unsubscribe(); };
    }, [roomId]);

    const startChat = async (initialMessage?: string) => {
        if (isStartingChat) return;
        setIsStartingChat(true);
        setStatus(null);
        try {
            const listing = listings.find((candidate) => candidate.status === 'active');
            if (!listing) throw new Error('This seller has no active listing to discuss.');
            const session = await getSupabaseSession();
            if (!session?.user) {
                setStatus('Sign in to message this seller.');
                onSignIn();
                return;
            }
            const id = await openDashboardChat(listing.id, resolvedSellerId, listing.name, initialMessage);
            setRoomId(id);
            if (supabase) {
                const { data, error } = await supabase.from('messages').select('id, sender_id, chat_id, text, created_at').eq('chat_id', id).order('created_at', { ascending: true });
                if (error) throw new Error(error.message || 'Unable to load chat history.');
                setMessages((data || []) as Message[]);
            }
            setStatus('Chat ready. Send a message to the seller.');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to start chat.');
        } finally {
            setIsStartingChat(false);
        }
    };

    React.useEffect(() => {
        if (hasOpenedPendingChat || loading || !pendingInitialMessage || viewerId === resolvedSellerId || !listings.length) return;
        setHasOpenedPendingChat(true);
        void startChat(pendingInitialMessage);
        window.history.replaceState({}, '', window.location.pathname);
    }, [hasOpenedPendingChat, loading, listings.length, pendingInitialMessage, resolvedSellerId, viewerId]);

    const sendMessage = async () => {
        if (!supabase || !roomId || !messageText.trim()) return;
        const text = maskWebLinksAndEmails(messageText.trim());
        try {
            const session = await getSupabaseSession();
            if (!session?.user) throw new Error('Sign in to send a message.');
            const { data, error } = await supabase.from('messages').insert({ chat_id: roomId, sender_id: session.user.id, text }).select('id, sender_id, chat_id, text, created_at').single();
            if (error || !data) throw new Error(error?.message || 'Unable to send message.');
            setMessages((current) => current.some((message) => message.id === data.id) ? current : [...current, data as Message]);
            setMessageText('');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to send message.');
        }
    };

    if (loading) return <section className="seller-profile-page"><p>Loading seller profile...</p></section>;
    if (!profile) return <section className="seller-profile-page"><p className="account-status" role="alert">{status || 'Seller profile not found.'}</p><button type="button" className="secondary-btn" onClick={onBack}>Back to marketplace</button></section>;
    const activeListing = listings.find((listing) => listing.status === 'active');

    return <section className="seller-profile-page">
        <ScreenToolbar isNativeApp={isNativeApp} actions={viewerId !== resolvedSellerId && <CommunitySafetyActions targetType="seller" targetId={resolvedSellerId} targetLabel={profile.full_name || 'this seller'} blockedUserId={resolvedSellerId} reportContext={`Seller ID: ${resolvedSellerId}\nName: ${profile.full_name || 'Arkana seller'}`} onBlocked={() => { setRoomId(null); setMessages([]); setMessageText(''); }} />}>
            <button type="button" className="messages-dashboard__back-button" onClick={onBack}><span aria-hidden="true">&lt;</span> Back</button>
        </ScreenToolbar>
        <header className="seller-profile-header">
            {profile.avatar_url ? <img src={profile.avatar_url} alt="" className="seller-profile-avatar" /> : <div className="seller-profile-avatar seller-profile-avatar--fallback">ARK</div>}
            <div><p className="eyebrow">Public seller profile</p><h1>{profile.full_name || 'Arkana seller'}</h1>{(profile.bio || viewerId !== resolvedSellerId) && <p>{profile.bio || 'Browse this seller\'s current marketplace listings.'}</p>}
                {!isNativeApp && profile.website_url && <a className="seller-website-link" href={profile.website_url} target="_blank" rel="noopener noreferrer nofollow">Visit their website</a>}
            </div>
            {viewerId === resolvedSellerId && <button type="button" className="secondary-btn" onClick={onEditProfile}>Edit profile</button>}
            {viewerId !== resolvedSellerId && activeListing && <div className="seller-profile-action"><DirectPaymentAction listingTitle={activeListing.name} directPaymentLink={profile.direct_payment_link} onChat={(initialMessage) => { void startChat(initialMessage); }} isStartingChat={isStartingChat} /></div>}
        </header>
        {status && <p className="account-status" role="status">{status}</p>}
        {viewerId === resolvedSellerId && (
            <section className="seller-direct-payment-panel">
                <div><p className="eyebrow">Your storefront</p><h2>Direct payment link</h2><p>Paste your own Stripe Payment Link, PayPal.me, or Revolut link. Buyers pay you directly — Arkana never touches the money.</p></div>
                {directPaymentLinkInput && !isEditingDirectPaymentLink ? (
                    <div className="seller-direct-payment-panel__saved">
                        <p>Your active payment link: {isIosApp() ? <span>{directPaymentLinkInput}</span> : <a href={directPaymentLinkInput} target="_blank" rel="noopener noreferrer nofollow">{directPaymentLinkInput}</a>}</p>
                        <button type="button" className="seller-direct-payment-panel__edit-btn" onClick={() => setIsEditingDirectPaymentLink(true)}>Edit link</button>
                    </div>
                ) : (
                    <form onSubmit={handleSaveDirectPaymentLink}>
                        <label className="seller-direct-payment-panel__field">Checkout link
                            <input type="url" value={directPaymentLinkInput} onChange={(event) => setDirectPaymentLinkInput(event.target.value)} placeholder="https://buy.stripe.com/... or https://paypal.me/yourname" />
                        </label>
                        <button type="submit" className="seller-direct-payment-panel__save-btn" disabled={isSavingDirectPaymentLink}>{isSavingDirectPaymentLink ? 'Saving...' : 'Save payment link'}</button>
                    </form>
                )}
            </section>
        )}
        {roomId && <div className="seller-chat-panel"><h2>Chat with {profile.full_name || 'seller'}</h2><div className="seller-chat-messages">{messages.length === 0 ? <p>No messages yet.</p> : messages.filter((message, index, allMessages) => !isListingOpeningMessage(message.text) || allMessages.findIndex((candidate) => isListingOpeningMessage(candidate.text)) === index).map((message) => <p key={message.id} style={{ whiteSpace: 'pre-line' }}>{formatChatMessage(message.text)}</p>)}</div><form onSubmit={(event) => { event.preventDefault(); void sendMessage(); }}><input value={messageText} onChange={(event) => setMessageText(event.target.value)} maxLength={2000} placeholder="Write a message" required /><button type="submit" className="secondary-btn">Send</button></form></div>}
        <div className="seller-profile-section-heading"><div><p className="eyebrow">Storefront</p><h2>Listings from {profile.full_name || 'this seller'}</h2></div><span>{listings.length} listings</span></div>
        <div className="seller-profile-grid">{listings.map((listing) => <SellerListingCard key={listing.id} listing={listing} />)}</div>
    </section>;
};

const SellerListingCard: React.FC<{ listing: MarketplaceListing }> = ({ listing }) => {
    const [currentImageIndex, setCurrentImageIndex] = React.useState(0);
    const images = listing.images;

    const changeImage = (event: React.MouseEvent<HTMLButtonElement>, direction: number) => {
        event.stopPropagation();
        setCurrentImageIndex((index) => (index + direction + images.length) % images.length);
    };

    return <article className="live-product-card">
        <div className="product-image-box product-image-box--carousel listing-image-frame">
            <CommunitySafetyActions placement="card" targetType="listing" targetId={listing.id} targetLabel="this seller" reportContext={`Listing: ${listing.name}\nSeller ID: ${listing.sellerId}`} />
            {images.length > 0 ? (
                <a className="listing-image-frame" href={images[currentImageIndex]} target="_blank" rel="noopener noreferrer" aria-label={`Open ${listing.name} photo ${currentImageIndex + 1}`} style={{ position: 'absolute', inset: 0 }}>
                    <img src={images[currentImageIndex]} alt={`${listing.name} photo ${currentImageIndex + 1}`} className="live-uploaded-img object-cover object-center mx-auto block" />
                </a>
            ) : <span className="default-card-emoji">🎴</span>}
            {images.length > 1 && <>
                <button type="button" className="listing-carousel__nav listing-carousel__nav--previous" aria-label="Previous image" onClick={(event) => changeImage(event, -1)}>‹</button>
                <button type="button" className="listing-carousel__nav listing-carousel__nav--next" aria-label="Next image" onClick={(event) => changeImage(event, 1)}>›</button>
            </>}
            <PremiumBadge listing={listing} />
        </div>
        <div className="product-details">
            <h3>{listing.name}</h3>
            {listing.status === 'sold'
                ? <div className="listing-sold-badge bg-red-600 text-white font-bold text-center px-4 py-2 rounded-md uppercase tracking-wider">SOLD</div>
                : <span className={`listing-type-badge listing-type-badge--${listing.listingType}`}>{listing.listingType === 'sale' ? `For sale - £${listing.price.toFixed(2)}` : listing.listingType === 'swap' ? 'Open to swap' : 'FREE - Free to a good home'}</span>}
            {listing.description && <p>{listing.description}</p>}
            {listing.externalStoreUrl && !isIosApp() && <a className="seller-profile-link" href={listing.externalStoreUrl} target="_blank" rel="noopener noreferrer nofollow" onClick={(event) => event.stopPropagation()}>Visit seller's web store</a>}
        </div>
    </article>;
};
