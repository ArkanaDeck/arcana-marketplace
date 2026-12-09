export function isValidListingPrice(price: number, listingType: 'sale' | 'swap' | 'free'): boolean {
    return Number.isFinite(price) && (listingType === 'sale' ? price > 0 : price === 0);
}
