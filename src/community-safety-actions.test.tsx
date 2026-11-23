import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./community-safety', () => ({
    getUserBlockState: vi.fn(),
    setUserBlocked: vi.fn(),
    submitCommunityReport: vi.fn(),
}));

import { CommunitySafetyActions } from './community-safety-actions';

describe('shared safety menu', () => {
    it.each(['seller', 'listing', 'chat'] as const)('keeps %s safety actions behind one accessible disclosure', (targetType) => {
        const html = renderToStaticMarkup(<CommunitySafetyActions targetType={targetType} targetId="target" targetLabel="this seller" reportContext="Test" blockedUserId="seller" />);
        expect(html.match(/<button\b/g)).toHaveLength(1);
        expect(html).toContain('aria-haspopup="menu"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).toContain('aria-label="More options: report');
        expect(html).not.toContain('account-text-btn');
        expect(html).not.toMatch(/>Report |>Block user</);
    });

    it('offers listing reporting without duplicate block controls on seller-profile cards', () => {
        const html = renderToStaticMarkup(<CommunitySafetyActions placement="card" targetType="listing" targetId="listing" targetLabel="this seller" reportContext="Test" />);
        expect(html).toContain('community-safety-actions--card');
        expect(html).toContain('aria-label="More options: report listing"');
        expect(html).not.toContain('block user');
    });
});
