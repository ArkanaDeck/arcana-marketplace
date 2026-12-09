const PAYMENT_HOSTS = new Set([
    'buy.stripe.com', 'checkout.stripe.com',
    'paypal.me', 'www.paypal.me', 'paypal.com', 'www.paypal.com',
    'wise.com', 'www.wise.com', 'wise.me',
    'revolut.me', 'www.revolut.me', 'revolut.com', 'www.revolut.com',
    'monzo.me', 'www.monzo.me', 'pay.monzo.com',
]);

export function isAllowedPaymentLink(value: string, verifiedStoreUrls: string[] = []): boolean {
    try {
        const url = new URL(value);
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname.endsWith('.')) return false;
        if (PAYMENT_HOSTS.has(url.hostname)) return true;
        return verifiedStoreUrls.some((store) => {
            const verified = new URL(store);
            return verified.protocol === 'https:' && !verified.username && !verified.password
                && !verified.port && verified.origin === url.origin;
        });
    } catch {
        return false;
    }
}
