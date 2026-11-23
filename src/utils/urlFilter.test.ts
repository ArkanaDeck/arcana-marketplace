import { describe, expect, it } from 'vitest';
import { maskWebLinksAndEmails, scanForWebLinksAndEmails } from './urlFilter';

const mask = '[Contact Link Hidden - Direct external routing is reserved for verified store accounts]';

describe('contact-link scanning and masking', () => {
    it.each([
        'http://example.test/deck',
        'https://example.test/deck?ref=123#details',
        'www.example.test/deck',
        ...['com', 'net', 'org', 'co.uk', 'io', 'link', 'app', 'xyz'].map((suffix) => `shop.example.${suffix}`),
        'HTTPS://EXAMPLE.COM/Deck',
        'user@domain.com',
        'name@yahoo.co.uk',
        'first.last+deck@sub.example.museum',
        "o'connor@example.org",
    ])('detects and masks the complete contact link: %s', (link) => {
        expect(scanForWebLinksAndEmails(`Contact: ${link}`)).toEqual([link]);
        expect(maskWebLinksAndEmails(`Contact: ${link}`)).toBe(`Contact: ${mask}`);
    });

    it.each([
        'SE16 6DW', 'SW1A 1AA', '123 High Street', '42 Example Road, London',
        '+44 7123 456789', '(020) 7946 0958', '+1 (415) 555-2671', '07123-456-789',
        '90210', '10001-1234', 'K1A 0B1', '10115 Berlin', '75008 Paris',
        'A lightly used deck, £20.00. Collection at 10:30.',
        '@seller', 'example.community', 'release.ios', 'example.network',
    ])('leaves shipping details and non-link text untouched: %s', (text) => {
        expect(scanForWebLinksAndEmails(text)).toEqual([]);
        expect(maskWebLinksAndEmails(text)).toBe(text);
    });

    it('does not exempt links just because shipping details are also present', () => {
        const text = '123 High Street, SE16 6DW, +44 7123 456789. Email user@example.com or visit shop.example.io/deck.';
        expect(scanForWebLinksAndEmails(text)).toEqual(['user@example.com', 'shop.example.io/deck']);
        expect(maskWebLinksAndEmails(text)).toBe(`123 High Street, SE16 6DW, +44 7123 456789. Email ${mask} or visit ${mask}.`);
    });

    it('preserves surrounding punctuation, balanced URL parentheses, and repeated links', () => {
        const text = '(https://example.com/deck(blue)), user@example.org; example.net, example.net!';
        expect(scanForWebLinksAndEmails(text)).toEqual([
            'https://example.com/deck(blue)', 'user@example.org', 'example.net', 'example.net',
        ]);
        expect(maskWebLinksAndEmails(text)).toBe(`(${mask}), ${mask}; ${mask}, ${mask}!`);
        expect(scanForWebLinksAndEmails(text)).toHaveLength(4);
    });
});
