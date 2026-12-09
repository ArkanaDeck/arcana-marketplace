import { supabase } from './supabase';

export type MessageAlert = {
    id: string;
    chat_id: string;
    message_id: string;
    recipient_id: string;
    read_at: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function conversationPath(chatId: unknown): string | null {
    return typeof chatId === 'string' && UUID.test(chatId)
        ? `/messages?chatId=${encodeURIComponent(chatId)}` : null;
}

export function mergeMessages<T extends { id: string; created_at: string }>(current: T[], incoming: T[]): T[] {
    const messages = new Map(current.map((message) => [message.id, message]));
    incoming.forEach((message) => messages.set(message.id, message));
    return [...messages.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export async function markConversationRead(chatId: string, messageIds: string[]): Promise<void> {
    if (!supabase) throw new Error('Supabase is not configured.');
    for (let offset = 0; offset < messageIds.length; offset += 500) {
        const { error } = await supabase.rpc('mark_chat_read', { p_chat_id: chatId, p_message_ids: messageIds.slice(offset, offset + 500) });
        if (error) throw new Error(error.message || 'Unable to update unread messages.');
    }
    window.dispatchEvent(new Event('arkana:messages-read'));
}
