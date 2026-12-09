import { describe, expect, it } from 'vitest';
import { isAllowedPaymentLink } from './payment-link';
import { scanForWebLinksAndEmails } from '../utils/urlFilter';

describe('dedicated payment link allowlist', () => {
    it.each([
        'https://buy.stripe.com/test', 'https://checkout.stripe.com/c/pay/test',
        'https://paypal.me/seller', 'https://www.paypal.com/paypalme/seller',
        'https://wise.com/pay/me/seller', 'https://wise.me/seller',
        'https://revolut.me/seller', 'https://monzo.me/seller', 'https://pay.monzo.com/test',
    ])('allows %s without exempting it from bio filtering', (url) => {
        expect(isAllowedPaymentLink(url)).toBe(true);
        expect(scanForWebLinksAndEmails(`Pay me at ${url}`)).toEqual([url]);
    });

    it.each([
        'https://paypal.me.evil.com/seller', 'https://evil.com/?next=paypal.me',
        'https://paypal.me@evil.com/', 'https://seller:password@paypal.me/',
        'http://paypal.me/seller', 'javascript:alert(1)', 'https://paypal.me:444/',
        'https://paypal.me./seller', 'https://unverified-shop.example/checkout',
    ])('rejects spoofed or unverified link %s', (url) => {
        expect(isAllowedPaymentLink(url)).toBe(false);
    });

    it('allows only the HTTPS origin of a server-verified store', () => {
        const verified = ['https://shop.example/store'];
        expect(isAllowedPaymentLink('https://shop.example/checkout/order', verified)).toBe(true);
        expect(isAllowedPaymentLink('https://shop.example.evil.com/checkout', verified)).toBe(false);
        expect(isAllowedPaymentLink('https://other.example/checkout', verified)).toBe(false);
    });
});
