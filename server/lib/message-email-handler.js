import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { logServerError } from './server-logger.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supplied = typeof req.headers.authorization === 'string' ? req.headers.authorization.replace(/^Bearer /, '') : '';
    if (!key || Buffer.byteLength(key) !== Buffer.byteLength(supplied)
        || !timingSafeEqual(Buffer.from(key), Buffer.from(supplied))) {
        return res.status(401).json({ error: 'Unauthorized.' });
    }
    let body;
    try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; }
    catch { return res.status(400).json({ error: 'Invalid notification JSON.' }); }
    if (!UUID.test(body?.notificationId || '')
        || !['subject', 'text', 'html'].every((field) => typeof body?.content?.[field] === 'string' && body.content[field].length > 0 && body.content[field].length <= 10000)) {
        return res.status(400).json({ error: 'A queued notification and email content are required.' });
    }
    if (!process.env.RESEND_API_KEY || !process.env.VITE_SUPABASE_URL) {
        logServerError('message-email', new Error('Supabase and Resend configuration required.'));
        return res.status(503).json({ error: 'Message email is not configured.' });
    }
    try {
        const client = createClient(process.env.VITE_SUPABASE_URL, key, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data: job, error } = await client.from('message_notifications')
            .select('message_id, recipient_id, read_at, email_complete, created_at').eq('id', body.notificationId).single();
        if (error) throw error;
        if (job.read_at || job.email_complete) return res.status(200).json({ skipped: true });
        if (Date.now() - Date.parse(job.created_at) < 30000) return res.status(409).json({ error: 'Notification is not due yet.' });
        const { data: allowed, error: reserveError } = await client.rpc('reserve_message_email', { p_notification_id: body.notificationId });
        if (reserveError) throw reserveError;
        if (!allowed) return res.status(200).json({ skipped: true });
        const { data: { user }, error: userError } = await client.auth.admin.getUserById(job.recipient_id);
        if (userError) throw userError;
        if (!user?.email) throw new Error('Message recipient has no email address.');
        const { data, error: emailError } = await new Resend(process.env.RESEND_API_KEY).emails.send({
            from: 'ArkCards <messages@arkcards.com>', to: [user.email],
            subject: body.content.subject, text: body.content.text, html: body.content.html,
        }, { idempotencyKey: `new-message/${job.message_id}` });
        if (emailError || !data?.id) throw new Error(emailError?.message || 'Email delivery was not accepted.');
        return res.status(200).json({ notified: true });
    } catch (error) {
        logServerError('message-email', error);
        return res.status(502).json({ error: 'Message email delivery failed; retry the queued notification.' });
    }
}
