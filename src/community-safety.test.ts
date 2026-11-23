import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    session: vi.fn(), rpc: vi.fn(), from: vi.fn(), insert: vi.fn(), remove: vi.fn(), eq: vi.fn(),
}));
vi.mock('./lib/supabase', () => ({
    getSupabaseSession: mocks.session,
    supabase: { rpc: mocks.rpc, from: mocks.from },
}));

import { setUserBlocked, submitCommunityReport } from './community-safety';

const reportId = '11111111-1111-4111-8111-111111111111';
const viewerId = '22222222-2222-4222-8222-222222222222';
const otherUserId = '33333333-3333-4333-8333-333333333333';
const notificationFetch = vi.fn<typeof fetch>();

beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({ user: { id: viewerId }, access_token: 'test-token' });
    mocks.rpc.mockResolvedValue({ data: reportId, error: null });
    mocks.from.mockReturnValue({ insert: mocks.insert, delete: mocks.remove });
    mocks.insert.mockResolvedValue({ error: null });
    mocks.remove.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValueOnce({ eq: mocks.eq }).mockResolvedValue({ error: null });
    notificationFetch.mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', notificationFetch);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('best-effort safety notifications', () => {
    it('saves the original report RPC and notifies using its returned ticket ID', async () => {
        await submitCommunityReport('listing', 'deck', '  A misleading listing  ');
        expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('submit_content_report', {
            p_target_type: 'listing', p_target_id: 'deck', p_details: 'A misleading listing',
        });
        expect(notificationFetch).toHaveBeenCalledExactlyOnceWith('https://arkcards.com/api/community?action=report', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' },
            body: JSON.stringify({ action: 'report', reportId }),
            keepalive: true,
        });
    });

    it.each(['report', 'block'])('does not wait for email delivery before resolving a saved %s', async (action) => {
        notificationFetch.mockReturnValue(new Promise<Response>(() => {}));
        if (action === 'report') await submitCommunityReport('seller', otherUserId, 'Report reason');
        else await setUserBlocked(otherUserId, true, { targetType: 'chat', targetId: 'conversation' });
        expect(notificationFetch).toHaveBeenCalledOnce();
    }, 1000);

    it('preserves the block insert and includes the source screen context', async () => {
        await setUserBlocked(otherUserId, true, { targetType: 'chat', targetId: 'conversation' });
        expect(mocks.from).toHaveBeenCalledExactlyOnceWith('user_blocks');
        expect(mocks.insert).toHaveBeenCalledExactlyOnceWith({ blocker_id: viewerId, blocked_id: otherUserId });
        expect(JSON.parse(String(notificationFetch.mock.calls[0][1]?.body))).toEqual({
            action: 'block', blockedUserId: otherUserId, targetType: 'chat', targetId: 'conversation',
        });
    });

    it('keeps unblocking unchanged and does not send an alert for an unblock', async () => {
        await setUserBlocked(otherUserId, false);
        expect(mocks.remove).toHaveBeenCalledOnce();
        expect(mocks.eq.mock.calls).toEqual([['blocker_id', viewerId], ['blocked_id', otherUserId]]);
        expect(notificationFetch).not.toHaveBeenCalled();
    });

    it.each(['report', 'block'])('never emails when the %s database write fails', async (action) => {
        mocks.rpc.mockResolvedValue({ data: null, error: { message: 'Save failed' } });
        mocks.insert.mockResolvedValue({ error: { message: 'Save failed' } });
        const save = action === 'report'
            ? submitCommunityReport('listing', 'deck', 'Report reason')
            : setUserBlocked(otherUserId, true);
        await expect(save).rejects.toThrow('Save failed');
        expect(notificationFetch).not.toHaveBeenCalled();
    });

    it.each(['network', 'http'])('logs a notification %s failure without failing the saved action', async (failure) => {
        if (failure === 'network') notificationFetch.mockRejectedValue(new Error('Network offline'));
        else notificationFetch.mockResolvedValue(new Response('{}', { status: 502 }));
        await expect(submitCommunityReport('chat', 'conversation', 'Report reason')).resolves.toBeUndefined();
        await vi.waitFor(() => expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining('The safety action was saved'), expect.any(Error),
        ));
    });

    it('logs a missing saved report ID without changing the report result', async () => {
        mocks.rpc.mockResolvedValue({ data: null, error: null });
        await expect(submitCommunityReport('listing', 'deck', 'Report reason')).resolves.toBeUndefined();
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining('missing report ID'));
        expect(notificationFetch).not.toHaveBeenCalled();
    });
});
