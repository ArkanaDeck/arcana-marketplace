import { getSupabaseSession, supabase } from './lib/supabase';

export type CommunityReportTargetType = 'listing' | 'seller' | 'chat';
type SafetyContext = { targetType: CommunityReportTargetType; targetId: string };
type SafetyNotification = { action: 'report'; reportId: string } | ({ action: 'block'; blockedUserId: string } & SafetyContext);

async function notifySafetyTeam(notification: SafetyNotification, token: string) {
    try {
        const response = await fetch('https://arkcards.com/api/community?action=report', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(notification),
            keepalive: true,
        });
        if (!response.ok) throw new Error(`Safety email notification failed (${response.status}).`);
    } catch (error) {
        console.error('[arkana:safety-notification] The safety action was saved, but its email notification failed:', error);
    }
}

export async function submitCommunityReport(targetType: CommunityReportTargetType, targetId: string, details: string) {
    const session = await getSupabaseSession();
    if (!session?.user) throw new Error('Sign in to report content.');
    if (!supabase) throw new Error('Supabase is not configured.');

    const { data, error } = await supabase.rpc('submit_content_report', {
        p_target_type: targetType,
        p_target_id: targetId,
        p_details: details.trim(),
    });
    if (error) throw new Error(error.message || 'Unable to submit this report.');
    if (typeof data !== 'string') {
        console.error('[arkana:safety-notification] The report was saved, but its notification could not be sent: missing report ID.');
        return;
    }
    void notifySafetyTeam({ action: 'report', reportId: data }, session.access_token);
}

export async function getUserBlockState(blockedUserId: string) {
    const session = await getSupabaseSession();
    if (!session?.user) return { viewerId: null, isBlocked: false };
    if (!supabase) throw new Error('Supabase is not configured.');

    const { data, error } = await supabase
        .from('user_blocks')
        .select('blocked_id')
        .eq('blocker_id', session.user.id)
        .eq('blocked_id', blockedUserId)
        .maybeSingle();
    if (error) throw new Error(error.message || 'Unable to check block status.');
    return { viewerId: session.user.id, isBlocked: Boolean(data) };
}

export async function setUserBlocked(blockedUserId: string, shouldBlock: boolean, context: SafetyContext = { targetType: 'seller', targetId: blockedUserId }) {
    const session = await getSupabaseSession();
    if (!session?.user) throw new Error('Sign in to block or unblock a user.');
    if (!supabase) throw new Error('Supabase is not configured.');
    if (session.user.id === blockedUserId) throw new Error('You cannot block your own account.');

    const query = supabase.from('user_blocks');
    const result = shouldBlock
        ? await query.insert({ blocker_id: session.user.id, blocked_id: blockedUserId })
        : await query.delete().eq('blocker_id', session.user.id).eq('blocked_id', blockedUserId);
    if (result.error) throw new Error(result.error.message || 'Unable to update the block list.');
    if (shouldBlock) void notifySafetyTeam({ action: 'block', blockedUserId, ...context }, session.access_token);
}