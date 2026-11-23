import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), getSupabaseSession: vi.fn() }));
vi.mock('./supabase', () => ({
    supabase: { from: mocks.from },
    getSupabaseSession: mocks.getSupabaseSession,
}));

import { INBOX_SIGN_IN_MESSAGE, initialListingMessage, loadDashboardConversations, openDashboardChat } from './dashboard-chat';
import { maskWebLinksAndEmails } from '../utils/urlFilter';

function query(data: unknown, error: { message: string } | null = null) {
    const result = { data, error };
    const response = Promise.resolve(result);
    return {
        select: vi.fn().mockReturnThis(),
        or: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        range: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        insert: vi.fn().mockReturnThis(),
        returns: vi.fn().mockResolvedValue(result),
        maybeSingle: vi.fn().mockResolvedValue(result),
        single: vi.fn().mockResolvedValue(result),
        then: response.then.bind(response),
    };
}

const buyerThread = {
    id: 'buying', buyer_id: 'viewer', seller_id: 'seller', created_at: '2026-11-20T10:00:00Z',
    listing: { name: 'Oracle deck', image: 'legacy.jpg', images: ['oracle.jpg'] },
    messages: [{ text: 'I can post it tomorrow.', created_at: '2026-11-22T10:00:00Z' }],
};
const sellerThread = {
    id: 'selling', buyer_id: 'buyer', seller_id: 'viewer', created_at: '2026-11-19T10:00:00Z',
    listing: { name: 'Tarot deck', image: 'tarot.jpg', images: null },
    messages: [{ text: 'Is collection possible?', created_at: '2026-11-23T09:00:00Z' }],
};

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSupabaseSession.mockResolvedValue({ user: { id: 'viewer' } });
});

describe('conversations inbox', () => {
    it('loads both buyer and seller threads with public names and latest-first previews', async () => {
        const chats = query([buyerThread, sellerThread]);
        const profiles = query([{ id: 'seller', full_name: 'Seller display name' }, { id: 'buyer', full_name: 'Buyer display name' }]);
        mocks.from.mockImplementation((table: string) => table === 'chats' ? chats : profiles);

        await expect(loadDashboardConversations()).resolves.toEqual([
            { id: 'selling', otherUserName: 'Buyer display name', listingTitle: 'Tarot deck', listingImage: 'tarot.jpg', latestMessage: 'Is collection possible?', updatedAt: '2026-11-23T09:00:00Z' },
            { id: 'buying', otherUserName: 'Seller display name', listingTitle: 'Oracle deck', listingImage: 'oracle.jpg', latestMessage: 'I can post it tomorrow.', updatedAt: '2026-11-22T10:00:00Z' },
        ]);
        expect(chats.or).toHaveBeenCalledWith('buyer_id.eq.viewer,seller_id.eq.viewer');
        expect(chats.order).toHaveBeenCalledWith('created_at', { referencedTable: 'messages', ascending: false });
        expect(chats.limit).toHaveBeenCalledWith(1, { referencedTable: 'messages' });
        expect(chats.select).toHaveBeenCalledWith('id, buyer_id, seller_id, created_at, listing:listings(name, image, images), messages(text, created_at)');
        expect(profiles.select).toHaveBeenCalledWith('id, full_name');
        expect(profiles.in).toHaveBeenCalledWith('id', ['seller', 'buyer']);
        expect(mocks.from.mock.calls.map(([table]) => table)).toEqual(['chats', 'public_profiles']);
    });

    it('keeps empty threads and unavailable public metadata usable without private email fallbacks', async () => {
        mocks.from.mockImplementation((table: string) => table === 'chats'
            ? query([{ ...buyerThread, listing: null, messages: [] }])
            : query([{ id: 'seller', full_name: null }]));

        await expect(loadDashboardConversations()).resolves.toEqual([{
            id: 'buying', otherUserName: 'Arkana member', listingTitle: 'Listing unavailable',
            listingImage: null, latestMessage: null, updatedAt: buyerThread.created_at,
        }]);
    });

    it('returns an empty inbox without querying profiles when no chats exist', async () => {
        mocks.from.mockReturnValue(query([]));
        await expect(loadDashboardConversations()).resolves.toEqual([]);
        expect(mocks.from).toHaveBeenCalledTimes(1);
    });

    it('paginates conversations rather than silently truncating the inbox', async () => {
        const firstPage = query(Array.from({ length: 100 }, (_, index) => ({ ...buyerThread, id: `thread-${index}` })));
        const secondPage = query([sellerThread]);
        const profiles = query([{ id: 'buyer', full_name: 'Buyer' }, { id: 'seller', full_name: 'Seller' }]);
        let chatPage = 0;
        mocks.from.mockImplementation((table: string) => table === 'chats' ? [firstPage, secondPage][chatPage++] : profiles);

        const conversations = await loadDashboardConversations();
        expect(conversations).toHaveLength(101);
        expect(conversations[0].id).toBe('selling');
        expect(firstPage.range).toHaveBeenCalledWith(0, 99);
        expect(secondPage.range).toHaveBeenCalledWith(100, 199);
    });

    it.each(['chats', 'public_profiles'])('surfaces %s failures instead of reporting an empty inbox', async (failedTable) => {
        mocks.from.mockImplementation((table: string) => table === failedTable
            ? query(null, { message: 'Database unavailable' })
            : query([buyerThread]));
        await expect(loadDashboardConversations()).rejects.toThrow('Database unavailable');
    });

    it('requires authentication before querying any conversations', async () => {
        mocks.getSupabaseSession.mockResolvedValue(null);
        await expect(loadDashboardConversations()).rejects.toThrow(INBOX_SIGN_IN_MESSAGE);
        expect(mocks.from).not.toHaveBeenCalled();
    });
});

describe('listing conversation opening', () => {
    const greetings = [
        initialListingMessage('Oracle deck'),
        "Hi, I'm interested in swapping for this deck!",
        "Hi, I'd love to claim this free listing!",
    ];

    it.each(greetings)('creates a conversation and sends the appropriate greeting: %s', async (greeting) => {
        const lookup = query(null);
        const create = query({ id: 'new-chat' });
        const history = query([]);
        const send = query(null);
        mocks.from.mockReturnValueOnce(lookup).mockReturnValueOnce(create).mockReturnValueOnce(history).mockReturnValueOnce(send);

        await expect(openDashboardChat('deck', 'seller', 'Oracle deck', greeting)).resolves.toBe('new-chat');
        expect(create.insert).toHaveBeenCalledWith({ listing_id: 'deck', buyer_id: 'viewer', seller_id: 'seller' });
        expect(send.insert).toHaveBeenCalledWith({ chat_id: 'new-chat', sender_id: 'viewer', text: greeting });
    });

    it.each(greetings)('reopens the existing thread without resending its greeting: %s', async (greeting) => {
        const lookup = query({ id: 'existing-chat' });
        const history = query([{ id: 'message', text: greeting }]);
        mocks.from.mockReturnValueOnce(lookup).mockReturnValueOnce(history);

        await expect(openDashboardChat('deck', 'seller', 'Oracle deck', greeting)).resolves.toBe('existing-chat');
        expect(lookup.insert).not.toHaveBeenCalled();
        expect(history.insert).not.toHaveBeenCalled();
        expect(mocks.from).toHaveBeenCalledTimes(2);
    });

    it('surfaces history failures instead of accidentally sending a duplicate greeting', async () => {
        mocks.from.mockReturnValueOnce(query({ id: 'existing-chat' }))
            .mockReturnValueOnce(query(null, { message: 'Unable to read history' }));
        await expect(openDashboardChat('deck', 'seller', 'Oracle deck')).rejects.toThrow('Unable to read history');
        expect(mocks.from).toHaveBeenCalledTimes(2);
    });

    it('masks opening-message links before saving and preserves delivery details', async () => {
        const send = query(null);
        mocks.from.mockReturnValueOnce(query({ id: 'existing-chat' }))
            .mockReturnValueOnce(query([])).mockReturnValueOnce(send);
        const text = 'Please contact seller@example.com or visit example.com. Collection: 123 High Street, SE16 6DW, +44 7123 456789.';
        await expect(openDashboardChat('deck', 'seller', 'Oracle deck', text)).resolves.toBe('existing-chat');
        expect(send.insert).toHaveBeenCalledWith({
            chat_id: 'existing-chat', sender_id: 'viewer',
            text: 'Please contact [Contact Link Hidden - Direct external routing is reserved for verified store accounts] or visit [Contact Link Hidden - Direct external routing is reserved for verified store accounts]. Collection: 123 High Street, SE16 6DW, +44 7123 456789.',
        });
    });

    it.each([false, true])('does not resend an existing opening message (previously masked: %s)', async (masked) => {
        const text = 'Please contact seller@example.com.';
        mocks.from.mockReturnValueOnce(query({ id: 'existing-chat' }))
            .mockReturnValueOnce(query([{ id: 'prior-message', text: masked ? maskWebLinksAndEmails(text) : text }]));
        await expect(openDashboardChat('deck', 'seller', 'Oracle deck', text)).resolves.toBe('existing-chat');
        expect(mocks.from).toHaveBeenCalledTimes(2);
    });
});
