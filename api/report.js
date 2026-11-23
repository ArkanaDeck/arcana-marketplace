import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { logServerError } from '../server/lib/server-logger.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPORT_TYPES = { listing: 'Listing', seller: 'Profile', chat: 'Chat' };

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]);
}

export default async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, OPTIONS');
        return res.status(405).json({ error: 'Method not allowed.' });
    }

    const token = typeof req.headers.authorization === 'string'
        ? req.headers.authorization.match(/^Bearer\s+(\S+)$/i)?.[1] : null;
    if (!token) return res.status(401).json({ error: 'Sign in before sending a safety notification.' });

    let body;
    try {
        body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } catch {
        return res.status(400).json({ error: 'Provide a valid JSON safety notification.' });
    }
    if (body?.action !== 'report' && body?.action !== 'block') return res.status(400).json({ error: 'Choose a report or block notification.' });
    if (body.action === 'report' && (typeof body.reportId !== 'string' || !UUID.test(body.reportId))) {
        return res.status(400).json({ error: 'A saved report ID is required.' });
    }
    if (body.action === 'block' && (
        typeof body.blockedUserId !== 'string' || !UUID.test(body.blockedUserId)
        || typeof body.targetType !== 'string' || !Object.hasOwn(REPORT_TYPES, body.targetType)
        || typeof body.targetId !== 'string' || !body.targetId.trim() || body.targetId.length > 100
    )) return res.status(400).json({ error: 'A blocked user and valid report context are required.' });

    const supabaseUrl = process.env.VITE_SUPABASE_URL || '';
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const apiKey = process.env.RESEND_API_KEY || '';
    if (!supabaseUrl || !serviceRoleKey || !apiKey) {
        logServerError('report', new Error('Safety notifications require Supabase and Resend server configuration.'));
        return res.status(503).json({ error: 'Safety email notifications are not configured.' });
    }

    try {
        const supabase = createClient(supabaseUrl, serviceRoleKey);
        const { data: { user }, error: userError } = await supabase.auth.getUser(token);
        if (userError || !user) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });

        let targetType;
        let targetId;
        let reason;
        let createdAt;
        let idempotencyKey;
        let blockedUserId;
        if (body.action === 'report') {
            const { data: ticket, error: ticketError } = await supabase.from('support_tickets')
                .select('id').eq('id', body.reportId).eq('user_id', user.id).maybeSingle();
            if (ticketError) throw ticketError;
            if (!ticket) return res.status(404).json({ error: 'Saved report not found.' });
            const { data: message, error: messageError } = await supabase.from('support_messages')
                .select('content, created_at').eq('ticket_id', ticket.id).eq('sender_id', user.id)
                .order('created_at', { ascending: true }).limit(1).maybeSingle();
            if (messageError) throw messageError;
            const report = typeof message?.content === 'string'
                ? message.content.match(/^Community report\nType: (listing|seller|chat)\nTarget ID: ([^\n]+)\nDetails: ([\s\S]+)$/) : null;
            if (!report) return res.status(404).json({ error: 'Saved community report not found.' });
            [, targetType, targetId, reason] = report;
            createdAt = message.created_at;
            idempotencyKey = `safety-report/${ticket.id}`;
        } else {
            const { data: block, error: blockError } = await supabase.from('user_blocks')
                .select('created_at').eq('blocker_id', user.id).eq('blocked_id', body.blockedUserId).maybeSingle();
            if (blockError) throw blockError;
            if (!block) return res.status(404).json({ error: 'Saved block not found.' });
            targetType = body.targetType;
            targetId = body.targetId.trim();
            blockedUserId = body.blockedUserId;
            reason = 'User chose to block this account. No additional reason was requested.';
            createdAt = block.created_at;
            idempotencyKey = `safety-block/${user.id}/${blockedUserId}/${createdAt}`;
        }

        const timestamp = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Europe/London', dateStyle: 'full', timeStyle: 'long',
        }).format(new Date(createdAt));
        const fields = [
            ['Action', body.action === 'report' ? 'Report' : 'Block'],
            ['Report Type', REPORT_TYPES[targetType]],
            ['Reporter ID', user.id],
            ['Reported User/Listing/Chat ID', blockedUserId || targetId],
            ...(blockedUserId ? [['Source listing/profile/chat ID', targetId]] : []),
            ['Reason', reason],
            ['Timestamp (UK)', timestamp],
        ];
        const { data, error } = await new Resend(apiKey).emails.send({
            from: 'ArkCards Safety <security@arkcards.com>',
            to: ['neslirawles@yahoo.co.uk', 'arkana.tarot.market@gmail.com'],
            subject: '🚨 ARKCARDS SAFETY ALERT: New Report / Block Filed',
            html: `<h1>ArkCards safety alert</h1><dl>${fields.map(([label, value]) => `<dt><strong>${escapeHtml(label)}</strong></dt><dd style="white-space:pre-wrap">${escapeHtml(value)}</dd>`).join('')}</dl>`,
        }, { idempotencyKey });
        if (error || !data?.id) {
            logServerError('report:email', new Error(error?.message || 'Resend did not confirm delivery acceptance.'));
            return res.status(502).json({ error: 'Unable to send the safety email notification.' });
        }
        return res.status(200).json({ notified: true });
    } catch (error) {
        logServerError('report', error);
        return res.status(500).json({ error: 'Unable to send the safety email notification.' });
    }
}
