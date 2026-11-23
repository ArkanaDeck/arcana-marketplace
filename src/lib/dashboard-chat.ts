import { getSupabaseSession, supabase } from './supabase';
import { maskWebLinksAndEmails } from '../utils/urlFilter';

export const INBOX_SIGN_IN_MESSAGE = 'Sign in to view your conversations.';

export type DashboardConversation = {
    id: string;
    otherUserName: string;
    listingTitle: string;
    listingImage: string | null;
    latestMessage: string | null;
    updatedAt: string;
};

type ConversationRow = {
    id: string;
    buyer_id: string;
    seller_id: string;
    created_at: string;
    listing: { name: string; image: string | null; images: string[] | null } | null;
    messages: { text: string | null; created_at: string }[];
};

export async function loadDashboardConversations(): Promise<DashboardConversation[]> {
    if (!supabase) throw new Error('Supabase is not configured.');
    const session = await getSupabaseSession();
    if (!session?.user) throw new Error(INBOX_SIGN_IN_MESSAGE);
    const userId = session.user.id;
    const conversations: DashboardConversation[] = [];
    const pageSize = 100;

    for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase
            .from('chats')
            .select('id, buyer_id, seller_id, created_at, listing:listings(name, image, images), messages(text, created_at)')
            .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
            .order('created_at', { ascending: false })
            .order('id')
            .order('created_at', { referencedTable: 'messages', ascending: false })
            .limit(1, { referencedTable: 'messages' })
            .range(offset, offset + pageSize - 1)
            .returns<ConversationRow[]>();
        if (error) throw new Error(error.message || 'Unable to load conversations.');
        const chats = data || [];
        if (!chats.length) break;

        const otherUserId = (chat: ConversationRow) => chat.buyer_id === userId ? chat.seller_id : chat.buyer_id;
        const participantIds = [...new Set(chats.map(otherUserId))];
        const { data: profiles, error: profileError } = await supabase
            .from('public_profiles')
            .select('id, full_name')
            .in('id', participantIds)
            .returns<{ id: string; full_name: string | null }[]>();
        if (profileError) throw new Error(profileError.message || 'Unable to load conversation names.');
        const names = new Map((profiles || []).map((profile) => [profile.id, profile.full_name?.trim()]));

        conversations.push(...chats.map((chat) => ({
            id: chat.id,
            otherUserName: names.get(otherUserId(chat)) || 'Arkana member',
            listingTitle: chat.listing?.name || 'Listing unavailable',
            listingImage: chat.listing?.images?.[0] || chat.listing?.image || null,
            latestMessage: chat.messages[0]?.text || null,
            updatedAt: chat.messages[0]?.created_at || chat.created_at,
        })));
        if (chats.length < pageSize) break;
    }

    return conversations.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
}

export const initialListingMessage = (listingTitle: string) => `Hi!
Is "${listingTitle}" still available?
I have a question about it and wanted to discuss delivery options.`;

export function isListingOpeningMessage(text: string): boolean {
    return /^Hi!\s*Is "[\s\S]+" still available\?\s*I have a question about it and wanted to discuss delivery options\.$/.test(text);
}

export function formatChatMessage(text: string): string {
    const legacyMatch = text.match(/^Hi!\s*Is "([\s\S]+)" still available\?\s*I have a question about it and wanted to discuss delivery options\.$/);
    return legacyMatch
        ? `Hi!\nIs "${legacyMatch[1]}" still available?\nI have a question about it and wanted to discuss delivery options.`
        : text;
}

export async function openDashboardChat(listingId: string, sellerId: string, listingTitle: string, openingMessage?: string) {
    if (!supabase) throw new Error('Supabase is not configured.');
    const session = await getSupabaseSession();
    if (!session?.user) throw new Error('Sign in to message this seller.');
    if (session.user.id === sellerId) throw new Error('You cannot message yourself.');

    const { data: existing, error: lookupError } = await supabase
        .from('chats')
        .select('id')
        .eq('listing_id', listingId)
        .eq('buyer_id', session.user.id)
        .eq('seller_id', sellerId)
        .maybeSingle();
    if (lookupError) throw new Error(lookupError.message || 'Unable to find this conversation.');

    let chatId = existing?.id;
    if (!chatId) {
        const { data: created, error: createError } = await supabase
            .from('chats')
            .insert({ listing_id: listingId, buyer_id: session.user.id, seller_id: sellerId })
            .select('id')
            .single();
        if (createError || !created) throw new Error(createError?.message || 'Unable to create this conversation.');
        chatId = created.id;
    }

    const originalMessage = openingMessage?.trim() || initialListingMessage(listingTitle);
    const messageText = maskWebLinksAndEmails(originalMessage);
    const { data: priorMessages, error: historyError } = await supabase
        .from('messages')
        .select('id, text')
        .eq('chat_id', chatId)
        .eq('sender_id', session.user.id);
    if (historyError) throw new Error(historyError.message || 'Unable to load conversation history.');
    const hasOpeningMessage = (priorMessages || []).some((message) => isListingOpeningMessage(message.text || '') || message.text === messageText || message.text === originalMessage);
    if (!hasOpeningMessage) {
        const { error: messageError } = await supabase.from('messages').insert({
            chat_id: chatId,
            sender_id: session.user.id,
            text: messageText,
        });
        if (messageError) throw new Error(messageError.message || 'Unable to seed the conversation.');
    }

    return chatId;
}
