import { scanForWebLinksAndEmails, STANDARD_CONTENT_LINK_MESSAGE } from '../utils/urlFilter';
import { supabase } from './supabase';

export async function getStandardContentLinkError(text: string, sellerId: string): Promise<string | null> {
    if (!scanForWebLinksAndEmails(text).length) return null;
    try {
        if (!supabase) throw new Error('Supabase is not configured.');
        const { data, error } = await supabase.from('public_profiles')
            .select('is_premium')
            .eq('id', sellerId)
            .maybeSingle();
        if (error) throw error;
        if (typeof data?.is_premium !== 'boolean') throw new Error('Premium status not found.');
        return data.is_premium ? null : STANDARD_CONTENT_LINK_MESSAGE;
    } catch (error) {
        console.error('[arkana:content-filter] Unable to verify premium status:', error);
        return 'Unable to verify your account status. Please try again.';
    }
}
