import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() }));
vi.mock('./supabase', () => ({
    supabase: { from: mocks.from },
}));

import { getStandardContentLinkError } from './content-filter';
import { STANDARD_CONTENT_LINK_MESSAGE } from '../utils/urlFilter';

beforeEach(() => {
    vi.resetAllMocks();
    mocks.from.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockReturnValue({ maybeSingle: mocks.maybeSingle });
    mocks.maybeSingle.mockResolvedValue({ data: { is_premium: false }, error: null });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => { vi.restoreAllMocks(); });

describe('standard listing and profile contact-link validation', () => {
    it('returns the exact inline error for standard content containing links', async () => {
        await expect(getStandardContentLinkError('Visit example.com or email seller@example.net', 'seller'))
            .resolves.toBe(STANDARD_CONTENT_LINK_MESSAGE);
        expect(mocks.from).toHaveBeenCalledWith('public_profiles');
        expect(mocks.select).toHaveBeenCalledWith('is_premium');
        expect(mocks.eq).toHaveBeenCalledWith('id', 'seller');
    });

    it('allows links when the server confirms the active premium badge', async () => {
        mocks.maybeSingle.mockResolvedValue({ data: { is_premium: true }, error: null });
        await expect(getStandardContentLinkError('Visit example.com', 'seller')).resolves.toBeNull();
    });

    it.each(['', 'A lovely deck.', '123 High Street, SE16 6DW. Call +44 7123 456789.'])(
        'allows link-free content without depending on premium lookup availability: %s', async (text) => {
            await expect(getStandardContentLinkError(text, 'seller')).resolves.toBeNull();
            expect(mocks.from).not.toHaveBeenCalled();
        },
    );

    it.each([
        { data: null, error: { message: 'Status lookup failed' } },
        { data: null, error: null },
        { data: {}, error: null },
    ])('returns an explicit error instead of bypassing validation when status is unavailable', async (result) => {
        mocks.maybeSingle.mockResolvedValue(result);
        await expect(getStandardContentLinkError('example.com', 'seller'))
            .resolves.toBe('Unable to verify your account status. Please try again.');
        expect(console.error).toHaveBeenCalled();
    });

    it('surfaces network failures so the form can retain the draft and stop saving', async () => {
        mocks.maybeSingle.mockRejectedValue(new Error('Network unavailable'));
        await expect(getStandardContentLinkError('example.com', 'seller'))
            .resolves.toBe('Unable to verify your account status. Please try again.');
        expect(console.error).toHaveBeenCalled();
    });
});
