import { getSupabaseSession, supabase } from './supabase';
import { isAllowedPaymentLink } from './payment-link';

// Requirement 2 backend: persists the seller's own external checkout link (Stripe Payment Link,
// PayPal.me, Revolut, etc.) to their profile row.
export async function saveDirectPaymentLink(link: string): Promise<void> {
    const session = await getSupabaseSession();
    if (!session?.user) throw new Error('Sign in before saving your payment link.');
    if (!supabase) throw new Error('Supabase is not configured.');

    const trimmed = link.trim();
    if (trimmed) {
        if (!isAllowedPaymentLink(trimmed)) {
            const { data: profile, error: profileError } = await supabase.from('public_profiles')
                .select('website_url').eq('id', session.user.id).maybeSingle();
            if (profileError) throw new Error(profileError.message || 'Unable to verify your store link.');
            const { data: listings, error: listingError } = await supabase.from('listings')
                .select('external_store_url').eq('seller_id', session.user.id)
                .eq('review_status', 'approved').eq('external_link_active', true)
                .gt('external_link_expires_at', new Date().toISOString());
            if (listingError) throw new Error(listingError.message || 'Unable to verify your store link.');
            const verified = [profile?.website_url, ...(listings || []).map((listing) => listing.external_store_url)]
                .filter((url): url is string => typeof url === 'string' && Boolean(url));
            if (!isAllowedPaymentLink(trimmed, verified)) {
                throw new Error('Use an HTTPS Stripe, PayPal, Wise, Revolut, Monzo, or verified store checkout link.');
            }
        }
    }

    const { error } = await supabase.from('profiles').update({ direct_payment_link: trimmed || null }).eq('id', session.user.id);
    if (error) throw new Error(error.message || 'Unable to save your payment link.');
}

// Requirement 3 data fetch: batches a lookup of each listed seller's direct payment link.
// Reads from the public_profiles VIEW (not the profiles table directly) because RLS on
// profiles only allows a seller to read their own row — the view is what's safe for buyers to read.
export async function getSellerDirectPaymentLinks(sellerIds: string[]): Promise<Record<string, string | null>> {
    if (!supabase || sellerIds.length === 0) return {};
    const uniqueIds = [...new Set(sellerIds)];
    const { data, error } = await supabase.from('public_profiles').select('id, direct_payment_link').in('id', uniqueIds);
    if (error) throw new Error(error.message || 'Unable to load seller payment links.');

    const linksBySellerId: Record<string, string | null> = {};
    for (const row of data || []) linksBySellerId[row.id] = row.direct_payment_link;
    return linksBySellerId;
}
