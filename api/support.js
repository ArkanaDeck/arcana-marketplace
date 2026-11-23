import { createClient } from '@supabase/supabase-js';
import { logServerError } from '../server/lib/server-logger.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MESSAGE_LENGTH = 2000;

// Legacy Telegram Markdown only treats these characters as formatting.
const escapeTelegramMarkdown = (value) => String(value).replace(/([_*`[])/g, '\\$1');

async function notifyTelegram({ message, userId, createdAt }) {
    const botToken = process.env.TELEGRAM_BOT_TOKEN || '';
    const chatId = process.env.TELEGRAM_CHAT_ID || '';
    if (!botToken || !chatId) {
        logServerError('support:telegram', new Error('Telegram support alerts require TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.'));
        return;
    }
    const timestamp = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London', dateStyle: 'full', timeStyle: 'long',
    }).format(new Date(createdAt || Date.now()));
    try {
        const response = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                parse_mode: 'Markdown',
                text: `🔮 *CRYSTAL BALL SUPPORT REQUEST*\n\n💬 *Message:* ${escapeTelegramMarkdown(message)}\n👤 *User ID:* ${escapeTelegramMarkdown(userId || 'Guest')}\n⏰ *Time:* ${timestamp}`,
            }),
            signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`Telegram responded with HTTP ${response.status}.`);
    } catch (error) {
        logServerError('support:telegram', error);
    }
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
    if (!token) return res.status(401).json({ error: 'Sign in to contact Arkana support.' });

    let body;
    try {
        body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } catch {
        return res.status(400).json({ error: 'Provide a valid JSON support message.' });
    }
    const content = typeof body?.message === 'string' ? body.message.trim() : '';
    if (!content || content.length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({ error: `Write a support message of up to ${MAX_MESSAGE_LENGTH} characters.` });
    }
    if (body.ticketId != null && (typeof body.ticketId !== 'string' || !UUID.test(body.ticketId))) {
        return res.status(400).json({ error: 'Invalid support ticket.' });
    }

    const supabaseUrl = process.env.VITE_SUPABASE_URL || '';
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '';
    if (!supabaseUrl || !anonKey) {
        logServerError('support', new Error('Support messages require Supabase server configuration.'));
        return res.status(503).json({ error: 'Support chat is not configured.' });
    }

    let user;
    let ticketId;
    let saved;
    try {
        // Act as the signed-in user so the existing support RLS policies apply unchanged.
        const supabase = createClient(supabaseUrl, anonKey, {
            auth: { persistSession: false, autoRefreshToken: false },
            global: { headers: { Authorization: `Bearer ${token}` } },
        });
        const { data: userData, error: userError } = await supabase.auth.getUser(token);
        user = userData?.user;
        if (userError || !user) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });

        ticketId = body.ticketId || null;
        if (!ticketId) {
            const { data: ticket, error: ticketError } = await supabase
                .from('support_tickets')
                .insert({ user_id: user.id })
                .select('id')
                .single();
            if (ticketError || !ticket) throw new Error(ticketError?.message || 'Unable to create support ticket.');
            ticketId = ticket.id;
        }
        const { data, error } = await supabase.from('support_messages').insert({ ticket_id: ticketId, chat_id: null, sender_id: user.id, text: content, content }).select('id, sender_id, text, created_at').single();
        if (error || !data) throw new Error(error?.message || 'Unable to send support message.');
        saved = data;
    } catch (error) {
        logServerError('support', error);
        return res.status(500).json({ error: 'Unable to send support message.' });
    }

    await notifyTelegram({ message: content, userId: user.id, createdAt: saved.created_at });
    return res.status(200).json({ ticketId, message: saved });
}
