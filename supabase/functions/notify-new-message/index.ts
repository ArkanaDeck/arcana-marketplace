import { createClient } from 'npm:@supabase/supabase-js@2.112.4';
import { createApnsJwt, sendApplePush, sendMessageEmailViaGateway } from './delivery.ts';

function required(name: string): string {
    const value = Deno.env.get(name);
    if (!value) throw new Error(`Missing notification secret: ${name}`);
    return value;
}

Deno.serve(async (request: Request) => {
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const secret = Deno.env.get('MESSAGE_NOTIFICATION_SECRET');
    if (!secret || request.headers.get('x-notification-secret') !== secret) return new Response('Unauthorized', { status: 401 });
    try {
        const client = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
            auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data: jobs, error: claimError } = await client.rpc('claim_message_notifications');
        if (claimError) throw claimError;
        let failed = 0;
        let apnsJwt: Promise<string> | undefined;
        for (const job of jobs || []) {
            const errors: string[] = [];
            let pushComplete = job.push_complete;
            let emailComplete = job.email_complete;
            try {
                const { data: fresh, error: freshError } = await client.from('message_notifications').select('read_at').eq('id', job.id).maybeSingle();
                if (freshError) throw freshError;
                if (!fresh) continue;
                const { data: chat, error: chatError } = await client.from('chats').select('buyer_id, seller_id, listing_id').eq('id', job.chat_id).single();
                if (chatError) throw chatError;
                const { data: blocks, error: blockError } = await client.from('user_blocks').select('blocker_id')
                    .or(`and(blocker_id.eq.${chat.buyer_id},blocked_id.eq.${chat.seller_id}),and(blocker_id.eq.${chat.seller_id},blocked_id.eq.${chat.buyer_id})`);
                if (blockError) throw blockError;
                if (fresh.read_at || blocks?.length) {
                    pushComplete = true;
                    emailComplete = true;
                } else {
                    const { data: message, error: messageError } = await client.from('messages').select('text, sender_id').eq('id', job.message_id).single();
                    if (messageError) throw messageError;
                    const { data: sender, error: senderError } = await client.from('public_profiles').select('full_name').eq('id', message.sender_id).maybeSingle();
                    if (senderError) throw senderError;
                    const { data: listing, error: listingError } = await client.from('listings').select('name').eq('id', chat.listing_id).maybeSingle();
                    if (listingError) throw listingError;
                    const details = {
                        senderName: sender?.full_name?.trim().slice(0, 100) || 'An ArkCards member',
                        listingTitle: listing?.name || 'Your deck conversation',
                        preview: (message.text || '').slice(0, 180), chatId: job.chat_id,
                    };
                    if (!pushComplete) {
                        try {
                            const { data: tokens, error: tokenError } = await client.from('push_tokens').select('token, environment').eq('user_id', job.recipient_id);
                            if (tokenError) throw tokenError;
                            if (tokens?.length) {
                                const { data: count, error: countError } = await client.rpc('message_badge_count', { p_recipient_id: job.recipient_id });
                                if (countError) throw countError;
                                apnsJwt ??= createApnsJwt(required('APNS_TEAM_ID'), required('APNS_KEY_ID'), required('APNS_PRIVATE_KEY'));
                                const jwt = await apnsJwt;
                                for (const { token, environment } of tokens) {
                                    const { data: delivered, error: deliveredError } = await client.rpc('message_push_delivered', { p_notification_id: job.id, p_token: token });
                                    if (deliveredError) throw deliveredError;
                                    if (delivered) continue;
                                    const result = await sendApplePush({
                                        token, jwt, topic: 'com.arkcards.app',
                                        sandbox: environment === 'sandbox',
                                        badge: count || 0, messageId: job.message_id, details,
                                    });
                                    if (result === 'invalid-token') {
                                        const { error } = await client.from('push_tokens').delete().eq('token', token);
                                        if (error) throw error;
                                        console.warn('[notify-new-message] Removed invalid APNs registration', { notificationId: job.id });
                                    } else {
                                        const { error } = await client.rpc('record_message_push', { p_notification_id: job.id, p_token: token });
                                        if (error) throw error;
                                    }
                                }
                            }
                            pushComplete = true;
                        } catch (error) {
                            errors.push(error instanceof Error ? error.message : String(error));
                        }
                    }
                    // Give a recipient reading the live thread time to acknowledge the message.
                    if (!emailComplete && Date.now() - Date.parse(job.created_at) >= 30000) {
                        try {
                            const { data: allowed, error: reserveError } = await client.rpc('reserve_message_email', { p_notification_id: job.id });
                            if (reserveError) throw reserveError;
                            if (allowed) {
                                await sendMessageEmailViaGateway(required('SUPABASE_SERVICE_ROLE_KEY'), job.id, details);
                            }
                            emailComplete = true;
                        } catch (error) {
                            errors.push(error instanceof Error ? error.message : String(error));
                        }
                    }
                }
            } catch (error) {
                errors.push(error instanceof Error ? error.message : String(error));
            }
            if (errors.length) {
                failed++;
                console.error('[notify-new-message]', { notificationId: job.id, errors });
            }
            const delay = errors.length ? Math.min(3600, 30 * 2 ** Math.min(job.attempts, 7)) : 30;
            const { error: saveError } = await client.from('message_notifications').update({
                push_complete: pushComplete, email_complete: emailComplete,
                next_attempt_at: new Date(Date.now() + delay * 1000).toISOString(),
                locked_until: null, last_error: errors.length ? errors.join('; ').slice(0, 2000) : null,
            }).eq('id', job.id);
            if (saveError) throw saveError;
        }
        return Response.json({ processed: jobs?.length || 0, failed }, { status: failed ? 503 : 200 });
    } catch (error) {
        console.error('[notify-new-message] Worker failed', error);
        return Response.json({ error: 'Notification delivery failed; queued messages will retry.' }, { status: 500 });
    }
});
